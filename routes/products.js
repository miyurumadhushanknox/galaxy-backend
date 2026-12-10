const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { authMiddleware, requireRole } = require('../middleware/auth');

router.use(authMiddleware);

// GET /api/products - list all products with stock levels
router.get('/', async (req, res) => {
  try {
    let products = [];
    let error = null;
    for (let from = 0; ; from += 1000) {
    const { data, error: pageErr } = await supabase
    .from('products')
    .select(`
  *,
  stock_levels (
    quantity,
    warehouse_id,
    warehouses ( id, name, location, manager, capacity, type, code )
  )
`)
          .eq('business_id', req.businessId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, from + 999);
        if (pageErr) { error = pageErr; break; }
        products = products.concat(data);
        if (data.length < 1000) break;
      }

    if (error) throw error;

// Fetch creator names
const creatorIds = [...new Set(products.filter(p=>p.created_by).map(p=>p.created_by))];
let creatorMap = {};
if (creatorIds.length > 0) {
  const { data: users, error: usersErr } = await supabase.from('users').select('id, first_name, last_name').in('id', creatorIds);
  console.log('creatorIds:', creatorIds, 'users:', users, 'err:', usersErr);
  if (users) users.forEach(u => creatorMap[u.id] = (u.first_name||'') + ' ' + (u.last_name||'').trim());
  console.log('creatorMap:', creatorMap);
}
const productsWithCreator = products.map(p => ({ ...p, creator_name: creatorMap[p.created_by] || null }));
res.json(productsWithCreator);
  } catch (err) {
    console.error('Get products error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/products/page?offset=0&limit=50&search=abc — paged list
router.get('/page', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const search = (req.query.search || '').trim().replace(/[%,()]/g, '');

    let query = supabase
      .from('products')
      .select(`
  *,
  stock_levels (
    quantity,
    warehouse_id,
    warehouses ( id, name, location, manager, capacity, type, code )
  )
`, { count: 'exact' })
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);

    if (search) query = query.or(`name.ilike.%${search}%,code.ilike.%${search}%`);

    const { data, error, count } = await query;
    if (error) throw error;

    const creatorIds = [...new Set(data.filter(p => p.created_by).map(p => p.created_by))];
    let creatorMap = {};
    if (creatorIds.length > 0) {
      const { data: users } = await supabase.from('users').select('id, first_name, last_name').in('id', creatorIds);
      if (users) users.forEach(u => creatorMap[u.id] = ((u.first_name || '') + ' ' + (u.last_name || '')).trim());
    }
    const products = data.map(p => ({ ...p, creator_name: creatorMap[p.created_by] || null }));

    res.json({ products, total: count });
  } catch (err) {
    console.error('Get products page error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/products/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('products')
      .select(`
        *,
        stock_levels (
          quantity,
          warehouse_id,
          warehouses ( id, name, location, manager, capacity, type, code )
        )
      `)
      .eq('id', req.params.id)
      .eq('business_id', req.businessId)
      .single();

    if (error || !data) return res.status(404).json({ error: 'Product not found' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/products - create product
router.post('/', requireRole('owner', 'admin', 'manager', 'stockkeeper'), async (req, res) => {
  try {
    const { name, sku, selling_price, purchase_price, low_stock_threshold, stock_levels, images, description, is_active, weight } = req.body;
    const code = sku;
    const sellingPrice = selling_price;
    const purchasePrice = purchase_price;
    const lowStockThreshold = low_stock_threshold;

    if (!name || !code || sellingPrice === undefined || purchasePrice === undefined) {
      return res.status(400).json({ error: 'Name, code, selling price and purchase price are required' });
    }

    // Check code not duplicate
    const { data: existing } = await supabase
      .from('products')
      .select('id')
      .eq('business_id', req.businessId)
      .eq('code', code.trim().toUpperCase())
      .single();

    if (existing) {
      return res.status(409).json({ error: 'Product code already exists' });
    }
    // Check product limit by plan
    const { data: cp } = await supabase
      .from('client_packages')
      .select('package_name')
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const productLimits = { basic: 500, nova: Infinity, monthly2k: 500, monthly5k: Infinity, stellar: Infinity, unlimited: Infinity };
    const plan = (cp?.package_name || 'basic').toLowerCase().replace(/\s*\(.*\)/, '').trim();
    const limit = productLimits[plan] ?? 500;

    if (limit !== Infinity) {
      const { count: productCount } = await supabase
        .from('products')
        .select('*', { count: 'exact', head: true })
        .eq('business_id', req.businessId);

      if (productCount >= limit) {
        return res.status(403).json({ error: `Your plan allows only ${limit} products. Upgrade to add more.` });
      }
    }
    // Create product
    const { data: product, error } = await supabase
      .from('products')
      .insert({
  business_id:  req.businessId,
  name:         name.trim(),
  code:         sku ? sku.trim().toUpperCase() : null,   // ← FIXED
  selling_price: selling_price,
  purchase_price: purchase_price,
  low_stock_threshold: low_stock_threshold || 5,
  images: images || [],
  description: req.body.description || req.body.desc || null,
  weight: req.body.weight || 0,
  is_active: is_active !== undefined ? is_active : true,
  created_by: req.user?.id || null,
})
      .select()
      .single();

    if (error) throw error;

    // Add initial stock levels for each warehouse
    if (stock_levels && stock_levels.length > 0) {
      const stockInserts = stock_levels.map(sl => ({
        business_id: req.businessId,
        product_id: product.id,
        warehouse_id: sl.warehouse_id,
        quantity: parseInt(sl.quantity) || 0
      }));
      await supabase.from('stock_levels').insert(stockInserts);
    }
    // Log history – new product created
    const firstStockLevel = stock_levels && stock_levels.length > 0 ? stock_levels[0] : null;
    const totalQty = stock_levels ? stock_levels.reduce((sum, sl) => sum + (parseInt(sl.quantity) || 0), 0) : 0;
    let warehouseQtyNote = '';
      if (stock_levels && stock_levels.length > 0) {
    const whIds = stock_levels.map(sl => sl.warehouse_id);
    const { data: whData } = await supabase.from('warehouses').select('id, name').in('id', whIds);
    const whMap = {};
      if (whData) whData.forEach(w => whMap[w.id] = w.name);
    warehouseQtyNote = stock_levels.map(sl => `${whMap[sl.warehouse_id] || sl.warehouse_id}:${parseInt(sl.quantity)||0}`).join(', ');
    }
    const { error: histErr } = await supabase.from('stock_history').insert({
      business_id: req.businessId,
      product_id: product.id,
      user_id: req.user?.id || null,
      action: 'create',
      quantity_change: totalQty,
      quantity_after: totalQty,
      warehouse_id: firstStockLevel ? firstStockLevel.warehouse_id : null,
      note: `Product created: ${product.name} | Purchase: ${req.body.purchasePrice || req.body.purchase_price || 0} | Sale: ${req.body.sellingPrice || req.body.selling_price || 0} | Warehouses: ${warehouseQtyNote}`
    });
    if (histErr) console.error('History insert error:', histErr);

    res.status(201).json(product);
  } catch (err) {
    console.error('Create product error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/products/:id - update product
router.put('/:id', requireRole('owner', 'admin', 'manager', 'stockkeeper'), async (req, res) => {
  try {
    const { name, sellingPrice, purchasePrice, lowStockThreshold, isActive } = req.body;

    const updateData = { updated_at: new Date().toISOString() };
    if (name !== undefined) updateData.name = name.trim();
    if (sellingPrice !== undefined) updateData.selling_price = sellingPrice;
    if (purchasePrice !== undefined) updateData.purchase_price = purchasePrice;
    if (lowStockThreshold !== undefined) updateData.low_stock_threshold = lowStockThreshold;
    if (isActive !== undefined) updateData.is_active = isActive;
    if (req.body.description !== undefined) updateData.description = req.body.description;
    if (req.body.sku !== undefined) {
    const { data: existing } = await supabase
    .from('products')
    .select('id')
    .eq('business_id', req.businessId)
    .eq('code', req.body.sku.trim().toUpperCase())
    .neq('id', req.params.id)
    .single();
    if (existing) {
    return res.status(409).json({ error: 'Product code already exists' });
    }
      updateData.code = req.body.sku.trim().toUpperCase();
  }
    if (req.body.weight !== undefined) updateData.weight = req.body.weight;
    if (req.body.images !== undefined) updateData.images = req.body.images;

    
    const { data, error } = await supabase
      .from('products')
      .update(updateData)
      .eq('id', req.params.id)
      .eq('business_id', req.businessId)
      .select()
      .single();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Product not found' });

    res.json(data);
  } catch (err) {
    console.error('Update product error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/products/:id/stock - update stock for a specific warehouse
router.put('/:id/stock', requireRole('owner', 'admin', 'manager', 'stockkeeper'), async (req, res) => {
  try {
    const { warehouseId, quantity, action, note } = req.body;

    if (!warehouseId || quantity === undefined || !action) {
      return res.status(400).json({ error: 'warehouseId, quantity and action are required' });
    }

    // Get current stock
    const { data: current } = await supabase
      .from('stock_levels')
      .select('quantity')
      .eq('product_id', req.params.id)
      .eq('warehouse_id', warehouseId)
      .single();

    const currentQty = current ? current.quantity : 0;
    let newQty;

    if (action === 'set') {
      newQty = parseInt(quantity);
    } else if (action === 'add') {
      newQty = currentQty + parseInt(quantity);
    } else if (action === 'remove') {
      newQty = currentQty - parseInt(quantity);
      if (newQty < 0) return res.status(400).json({ error: 'Insufficient stock' });
    } else {
      return res.status(400).json({ error: 'Invalid action. Use: set, add, remove' });
    }

    // Upsert stock level
    const { error: stockError } = await supabase
      .from('stock_levels')
      .upsert({
        business_id: req.businessId,
        product_id: req.params.id,
        warehouse_id: warehouseId,
        quantity: newQty,
        updated_at: new Date().toISOString()
      }, { onConflict: 'product_id,warehouse_id' });

    if (stockError) throw stockError;

    // Log stock history
    await supabase.from('stock_history').insert({
      business_id: req.businessId,
      product_id: req.params.id,
      warehouse_id: warehouseId,
      user_id: req.user.id,
      action: action === 'set' ? 'adjust' : action,
      quantity_change: newQty - currentQty,
      quantity_before: currentQty,
      quantity_after: newQty,
      note: note || null
    });

    res.json({ message: 'Stock updated', newQuantity: newQty });
  } catch (err) {
    console.error('Update stock error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/products/transfer - transfer stock between warehouses
router.post('/transfer', requireRole('owner', 'admin', 'manager', 'stockkeeper'), async (req, res) => {
  try {
    const { productId, fromWarehouseId, toWarehouseId, quantity, note } = req.body;

    if (!productId || !fromWarehouseId || !toWarehouseId || !quantity) {
      return res.status(400).json({ error: 'All fields required' });
    }

    if (fromWarehouseId === toWarehouseId) {
      return res.status(400).json({ error: 'Cannot transfer to the same warehouse' });
    }

    const qty = parseInt(quantity);

    // Get source stock
    const { data: fromStock } = await supabase
      .from('stock_levels')
      .select('quantity')
      .eq('product_id', productId)
      .eq('warehouse_id', fromWarehouseId)
      .single();

    if (!fromStock || fromStock.quantity < qty) {
      return res.status(400).json({ error: 'Insufficient stock in source warehouse' });
    }

    const { data: toStock } = await supabase
      .from('stock_levels')
      .select('quantity')
      .eq('product_id', productId)
      .eq('warehouse_id', toWarehouseId)
      .single();

    const toQty = toStock ? toStock.quantity : 0;

    // Deduct from source
    await supabase.from('stock_levels').upsert({
      business_id: req.businessId,
      product_id: productId,
      warehouse_id: fromWarehouseId,
      quantity: fromStock.quantity - qty,
      updated_at: new Date().toISOString()
    }, { onConflict: 'product_id,warehouse_id' });

    // Add to destination
    await supabase.from('stock_levels').upsert({
      business_id: req.businessId,
      product_id: productId,
      warehouse_id: toWarehouseId,
      quantity: toQty + qty,
      updated_at: new Date().toISOString()
    }, { onConflict: 'product_id,warehouse_id' });

    // Log transfer
    await supabase.from('stock_transfers').insert({
      business_id: req.businessId,
      product_id: productId,
      from_warehouse_id: fromWarehouseId,
      to_warehouse_id: toWarehouseId,
      quantity: qty,
      transferred_by: req.user.id,
      note: note || null
    });

    // Log stock history for both warehouses
    await supabase.from('stock_history').insert([
      {
        business_id: req.businessId,
        product_id: productId,
        warehouse_id: fromWarehouseId,
        user_id: req.user.id,
        action: 'transfer',
        quantity_change: -qty,
        quantity_before: fromStock.quantity,
        quantity_after: fromStock.quantity - qty,
        note: `Transfer to warehouse`
      },
      {
        business_id: req.businessId,
        product_id: productId,
        warehouse_id: toWarehouseId,
        user_id: req.user.id,
        action: 'transfer',
        quantity_change: qty,
        quantity_before: toQty,
        quantity_after: toQty + qty,
        note: `Transfer from warehouse`
      }
    ]);

    res.json({ message: 'Transfer complete' });
  } catch (err) {
    console.error('Transfer error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/products/:id/history - stock history
router.get('/:id/history', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('stock_history')
      .select(`*, warehouses(name), users(first_name, last_name)`)
      .eq('product_id', req.params.id)
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/products/:id
router.delete('/:id', requireRole('owner', 'admin'), async (req, res) => {
    try {
    // Get product name before deleting
    const { data: prod } = await supabase
      .from('products')
      .select('name, code')
      .eq('id', req.params.id)
      .eq('business_id', req.businessId)
      .single();

    // Log history BEFORE deleting (foreign key requires product to exist)
    const { error: delHistErr } = await supabase.from('stock_history').insert({
     business_id: req.businessId,
     product_id: req.params.id,
     user_id: req.user?.id || null,
     action: 'delete',
     note: `Product deleted: ${prod?.name || req.params.id} | Code: ${prod?.code || ''}`
     });
if (delHistErr) console.error('Delete history error:', delHistErr);

const { error } = await supabase
  .from('products')
  .delete()
  .eq('id', req.params.id)
  .eq('business_id', req.businessId);

if (error) throw error;

    res.json({ message: 'Product deleted' });
  } catch (err) {
    console.error('Delete product error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/products/history/all - all stock history for business
router.get('/history/all', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('stock_history')
      .select('*, products(name, code), warehouses(name), users(first_name, last_name)')
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
