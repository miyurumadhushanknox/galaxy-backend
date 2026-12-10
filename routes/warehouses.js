const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { authMiddleware, requireRole } = require('../middleware/auth');

router.use(authMiddleware);

// GET /api/warehouses
router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('warehouses')
      .select('*')
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/warehouses
router.post('/', requireRole('owner', 'admin'), async (req, res) => {
  try {
    const { name, location, manager, capacity, type, code } = req.body;
    if (!name) return res.status(400).json({ error: 'Name is required' });

    // Check warehouse limit based on plan
    const { data: cp } = await supabase
    .from('client_packages')
    .select('package_name')
    .eq('business_id', req.businessId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

    const { count: whCount } = await supabase
    .from('warehouses')
    .select('*', { count: 'exact', head: true })
    .eq('business_id', req.businessId);

    const limits = { basic: 1, nova: 3, monthly2k: 1, monthly5k: 3, stellar: Infinity, unlimited: Infinity };
    const plan = (cp?.package_name || 'basic').toLowerCase().replace(/\s*\(.*\)/, '').trim();
    const limit = limits[plan] ?? 1;

    if (whCount >= limit) {
    const planDisplay = { basic: 'Basic', nova: 'Nova', monthly2k: 'Basic', monthly5k: 'Nova', stellar: 'Stellar', unlimited: 'Stellar' };
    return res.status(403).json({ error: `Your ${planDisplay[plan] || plan} plan allows only ${limit} warehouse${limit === 1 ? '' : 's'}. Upgrade to add more.` });
    }

    const { data, error } = await supabase
      .from('warehouses')
      .insert({ business_id: req.businessId, name: name.trim(), location: location?.trim(), manager: manager?.trim() || null, capacity: capacity || null, type: type || null, code: code?.trim() || null })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/warehouses/:id
router.put('/:id', requireRole('owner', 'admin'), async (req, res) => {
  try {
    const { name, location, isActive, capacity, manager, type, code } = req.body;
    const updateData = {};
    if (name) updateData.name = name.trim();
    if (location !== undefined) updateData.location = location.trim();
    if (isActive !== undefined) updateData.is_active = isActive;
    if (capacity !== undefined) updateData.capacity = capacity;
    if (manager !== undefined) updateData.manager = manager?.trim() || null;
    if (type !== undefined) updateData.type = type;
    if (code !== undefined) updateData.code = code?.trim() || null;

    const { data, error } = await supabase
      .from('warehouses')
      .update(updateData)
      .eq('id', req.params.id)
      .eq('business_id', req.businessId)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
    } catch (err) {
    console.error('PUT warehouse error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/warehouses/:id
router.delete('/:id', requireRole('owner', 'admin'), async (req, res) => {
  try {
    const { error } = await supabase
      .from('warehouses')
      .delete()
      .eq('id', req.params.id)
      .eq('business_id', req.businessId);

    if (error) throw error;
    res.json({ message: 'Warehouse deleted' });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/warehouses/stock/:productId
router.get("/stock/:productId", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("stock_levels")
      .select("warehouse_id, quantity")
      .eq("product_id", req.params.productId)
      .eq("business_id", req.businessId)
      .gt("quantity", 0)
      .order("quantity", { ascending: false });
    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    res.status(500).json({ error: "Server error" });
  }
});

module.exports = router;
