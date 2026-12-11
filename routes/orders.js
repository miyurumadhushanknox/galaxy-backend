const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { cycleRange } = require('../utils/billingCycle');

router.use(authMiddleware);

// Helper: generate order code
async function generateOrderCode(businessId) {
  const { count } = await supabase
    .from('orders')
    .select('*', { count: 'exact', head: true })
    .eq('business_id', businessId);

  const num = String((count || 0) + 1).padStart(3, '0');
  return `ORD-${num}`;
}

// GET /api/orders
router.get('/', async (req, res) => {
  try {
    const { status, from, to, limit = 100, offset = 0 } = req.query;

    let query = supabase
      .from('orders')
      .select(`*, order_items(*)`)
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

    if (status) query = query.eq('status', status);
    if (from) query = query.gte('created_at', from);
    if (to) query = query.lte('created_at', to);

    const { data, error } = await query;
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Get orders error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/orders/page - paged list with total count
router.get('/page', async (req, res) => {
  try {
    const { status, from, to, search = '' } = req.query;
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);

    let query = supabase
      .from('orders')
      .select('*, order_items(*)', { count: 'exact' })
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);

    if (status) query = query.eq('status', status);
    if (from) query = query.gte('created_at', from);
    if (to) query = query.lte('created_at', to);

    const s = String(search).replace(/[%,()]/g, '').trim();
    if (s) {
      query = query.or(`customer_name.ilike.%${s}%,order_code.ilike.%${s}%,customer_phone.ilike.%${s}%`);
    }

    const { data, error, count } = await query;
    if (error) throw error;
    res.json({ orders: data || [], total: count || 0 });
  } catch (err) {
    console.error('Get orders page error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/orders/summary - full counts and totals (calculated inside the database)
// ?cycle=1 -> only the current billing cycle (based on the client's start_date)
router.get('/summary', async (req, res) => {
  try {
    let { from, to, addedBy, cycle } = req.query;
    let cycleInfo = null;
    if (cycle) {
      const { data: pkg } = await supabase
        .from('client_packages')
        .select('start_date')
        .eq('business_id', req.businessId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const c = cycleRange(pkg && pkg.start_date);
      from = c.start.toISOString();
      to = null;
      cycleInfo = { cycleStart: c.start.toISOString(), nextReset: c.next.toISOString() };
    }
    const { data, error } = await supabase.rpc('manage_orders_summary', {
      p_business: req.businessId,
      p_from: from || null,
      p_to: to || null,
      p_added_by: addedBy || null
    });
    if (error) throw error;
    res.json(cycleInfo ? Object.assign({}, data, cycleInfo) : data);
  } catch (err) {
    console.error('Orders summary error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/orders/my-summary - the logged-in user's own orders and totals for a period
router.get('/my-summary', async (req, res) => {
  try {
    const { from, to } = req.query;
    const { data, error } = await supabase.rpc('my_sales_summary', {
      p_business: req.businessId,
      p_user: String(req.user.id),
      p_from: from || null,
      p_to: to || null
    });
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('My sales summary error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/orders/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('orders')
      .select('*, order_items(*), payment_methods(id, name)')
      .eq('id', req.params.id)
      .eq('business_id', req.businessId)
      .single();

    if (error || !data) return res.status(404).json({ error: 'Order not found' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/orders - create order
router.post('/', requireRole('owner', 'admin', 'manager', 'sales'), async (req, res) => {
  try {
    const {
      customer_name, customer_phone, customer_phone2, customer_city, customer_address, customer_email,
      delivery_method, delivery_cost, payment_method,
      discount_code, discount_amount,
      items, note
    } = req.body;

    const customerName    = customer_name;
    const customerPhone   = customer_phone;
    const customerCity    = customer_city;
    const customerAddress = customer_address;
    const deliveryMethod  = delivery_method;
    const deliveryPrice   = delivery_cost || 0;
    const paymentMethod   = payment_method;
    const discountCode    = discount_code;
    const discountAmount  = discount_amount || 0;

    if (!customerName || !items || items.length === 0) {
      return res.status(400).json({ error: 'Customer name and at least one item are required' });
    }

    // Monthly order limit by package
    const { data: cpk } = await supabase
      .from('client_packages')
      .select('package_name, start_date')
      .eq('business_id', req.businessId)
      .maybeSingle();
    const planKey = (cpk?.package_name || 'basic').toLowerCase().replace(/\s*\(.*\)/, '').trim();
    const orderLimits = { basic: 100, nova: 500, stellar: Infinity };
    const orderLimit = orderLimits[planKey] ?? 100;
    if (orderLimit !== Infinity) {
      const monthStart = cycleRange(cpk?.start_date).start;
      const { count: monthCount } = await supabase
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', req.businessId)
        .gte('created_at', monthStart.toISOString());
      if ((monthCount || 0) >= orderLimit) {
        return res.status(403).json({ error: `Your plan allows only ${orderLimit} orders per month. Upgrade to add more.` });
      }
    }

    // Calculate totals
    let subtotal = 0;
    const processedItems = [];

    for (const item of items) {
      const productId = item.product_id || item.productId;
      if (!productId || !item.quantity) {
        return res.status(400).json({ error: 'Each item needs product_id and quantity' });
      }

      // Get product details (snapshot at time of order)
      const { data: product } = await supabase
        .from('products')
        .select('id, name, code, selling_price, purchase_price, images')
        .eq('id', productId)
        .eq('business_id', req.businessId)
        .single();

      if (!product) {
        return res.status(404).json({ error: `Product not found: ${productId}` });
      }

      const unitPrice = parseFloat(item.unit_price) || product.selling_price;
      const lineTotal = unitPrice * item.quantity;
      subtotal += lineTotal;

      processedItems.push({
        productId: product.id,
        warehouseId: item.warehouse_id || null,
        productName: product.name,
        productCode: product.code,
        purchasePrice: product.purchase_price,
        sellingPrice: unitPrice,
        productSellingPrice: product.selling_price,
        quantity: item.quantity,
        lineTotal,
        productImage: (product.images && product.images[0]) || null
      });
    }

    const processingFeeVal = parseFloat(req.body.processing_fee) || 0;
    const taxAmountVal = parseFloat(req.body.tax_amount) || 0;
    const paymentServiceChargeVal = parseFloat(req.body.payment_service_charge) || 0;
    const total = subtotal + (deliveryPrice || 0) - (discountAmount || 0) + processingFeeVal + taxAmountVal + paymentServiceChargeVal;
    const orderCode = await generateOrderCode(req.businessId);

    // Look up payment method name
    let paymentMethodName = null;
    if (paymentMethod) {
    const { data: pmData } = await supabase
      .from('payment_methods')
      .select('name')
      .eq('id', paymentMethod)
      .single();
    paymentMethodName = pmData?.name || null;
    }

    // Create order
    const { data: order, error: orderError } = await supabase
      .from('orders')
      .insert({
        business_id: req.businessId,
        order_code: orderCode,
        customer_name: customerName.trim(),
        customer_phone: customerPhone?.trim(),
        customer_city: customerCity?.trim(),
        customer_address: customerAddress?.trim(),
        customer_phone2: customer_phone2?.trim() || null,
        customer_email: customer_email?.trim() || null,
        delivery_method: deliveryMethod,
        delivery_price: deliveryPrice || 0,
        payment_method_name: paymentMethodName,
        discount_code: discountCode,
        discount_amount: discountAmount || 0,
        subtotal,
        total,
        note: note?.trim(),
        added_by: req.user.id,
        added_by_name: `${req.user.first_name} ${req.user.last_name}`,
        processing_fee: parseFloat(req.body.processing_fee) || 0,
        tax_amount: parseFloat(req.body.tax_amount) || 0,
        items_total: parseFloat(req.body.items_total) || 0,
        payment_service_charge: parseFloat(req.body.payment_service_charge) || 0,
        walk_in: req.body.walk_in === true || req.body.walk_in === 'true' || false
      })
      .select('*, order_items(*)')
      .single();

    if (orderError) throw orderError;

    // Create order items
    const orderItemsData = processedItems.map(item => ({
      business_id: req.businessId,
      order_id: order.id,
      order_code: orderCode,
      product_id: item.productId,
      product_name: item.productName,
      product_code: item.productCode,
      purchase_price: item.purchasePrice,
      selling_price: item.sellingPrice,
      product_selling_price: item.productSellingPrice || null,
      quantity: item.quantity,
      line_total: item.lineTotal,
      product_image: item.productImage || null
    }));

    await supabase.from('order_items').insert(orderItemsData);

    // Deduct stock (from first available warehouse or specified warehouse)
    for (const item of processedItems) {
      let stockQuery = supabase
        .from('stock_levels')
        .select('warehouse_id, quantity')
        .eq('product_id', item.productId)
        .eq('business_id', req.businessId)
        .gt('quantity', 0);

      if (item.warehouseId) {
        stockQuery = stockQuery.eq('warehouse_id', item.warehouseId);
      } else {
        stockQuery = stockQuery.order('quantity', { ascending: false });
      }

      const { data: stockLevels } = await stockQuery;

      let remaining = item.quantity;
      if (stockLevels) {
        for (const stock of stockLevels) {
          if (remaining <= 0) break;
          const deduct = Math.min(stock.quantity, remaining);
          await supabase.from('stock_levels').upsert({
            business_id: req.businessId,
            product_id: item.productId,
            warehouse_id: stock.warehouse_id,
            quantity: stock.quantity - deduct,
            updated_at: new Date().toISOString()
          }, { onConflict: 'product_id,warehouse_id' });

          await supabase.from('stock_history').insert({
            business_id: req.businessId,
            product_id: item.productId,
            warehouse_id: stock.warehouse_id,
            user_id: req.user.id,
            action: 'sale',
            quantity_change: -deduct,
            quantity_before: stock.quantity,
            quantity_after: stock.quantity - deduct,
            note: `Order ${orderCode}`
          });

          remaining -= deduct;
        }
      }

      // Update total sold
      try {
        const { error: rpcError } = await supabase.rpc('increment_total_sold', {
          p_product_id: item.productId,
          p_quantity: item.quantity
        });
        if (rpcError) throw rpcError;
      } catch (e) {
        // If RPC not available, update directly
        const { data: prodData } = await supabase.from('products')
          .select('total_sold')
          .eq('id', item.productId)
          .single();
        await supabase.from('products').update({
          total_sold: (prodData?.total_sold || 0) + item.quantity
        }).eq('id', item.productId);
      }
    }

  // Fetch complete order with items after creation
  const { data: fullOrder } = await supabase
  .from('orders')
  .select('*, order_items(*)')
  .eq('id', order.id)
  .eq('business_id', req.businessId)
  .single();
res.status(201).json(fullOrder || order);
  } catch (err) {
    console.error('Create order error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/orders/:id - update full order
router.put('/:id', requireRole('owner', 'admin', 'manager', 'sales'), async (req, res) => {
  try {
    const { id } = req.params;
    const { items, customer, city, phone, phone2, email, note, address, delivery, payment, discount, deliveryCost, serviceCharge, tax, processingFee, total } = req.body;
    const { data, error } = await supabase
      .from('orders')
      .update({ 
        customer_name: customer, 
        customer_address: address,
        customer_city: city, 
        customer_phone: phone, 
        customer_phone2: phone2, 
        customer_email: email,
        note,
        delivery_method: delivery, 
        payment_method: payment, 
        discount_amount: discount, 
        delivery_price: deliveryCost, 
        payment_service_charge: serviceCharge, 
        tax_amount: tax, 
        processing_fee: processingFee, 
        total, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('business_id', req.businessId)
      .select()
      .single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Order not found' });
    if (items && Array.isArray(items)) {
    await supabase.from('order_items').delete().eq('order_id', id).eq('business_id', req.businessId);
        const productIds = items.map(i => i.pid);
        const { data: productsData } = await supabase.from('products').select('id, purchase_price, selling_price').in('id', productIds).eq('business_id', req.businessId);
        const ppMap = Object.fromEntries((productsData||[]).map(p=>[p.id, {pp: p.purchase_price, sp: p.selling_price}]));
        const newItems = items.map(item => ({
          order_id: id,
          business_id: req.businessId,
          order_code: data.order_code,
          product_id: item.pid,
          product_name: item.name,
          product_code: item.code,
          purchase_price: ppMap[item.pid]?.pp||0,
          selling_price: item.price, 
          product_selling_price: ppMap[item.pid]?.sp||0,
          quantity: item.qty,
          line_total: item.price * item.qty,
          product_image: item.image || null
        }));
    if (newItems.length) await supabase.from('order_items').insert(newItems);
}
res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/orders/:id/status - update order status
router.put('/:id/status', requireRole('owner', 'admin', 'manager', 'sales', 'delivery'), async (req, res) => {
  try {
  const { status, reason } = req.body;
  const validStatuses = ['processing', 'ready', 'delivering', 'onhold', 'rescheduled', 'delivered', 'cancelled', 'returned', 'refunded'];

  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  // Fetch current status_history
  const { data: existing } = await supabase
    .from('orders')
    .select('status_history')
    .eq('id', req.params.id)
    .eq('business_id', req.businessId)
    .single();

  const history = existing?.status_history || [];
  history.push({ status, at: new Date().toISOString() });

  const { data, error } = await supabase
    .from('orders')
    .update({
      status,
      cancel_reason: reason || null,
      updated_at: new Date().toISOString(),
      delivered_at: status === 'delivered' ? new Date().toISOString() : undefined,
      status_history: history
    })
    .eq('id', req.params.id)
    .eq('business_id', req.businessId)
    .select()
    .single();

  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'Order not found' });

  res.json(data);
} catch (err) {
  console.error('Update order status error:', err);
  res.status(500).json({ error: 'Server error' });
}
});

module.exports = router;
