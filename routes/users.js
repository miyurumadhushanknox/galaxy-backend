const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const supabase = require('../config/supabase');
const { authMiddleware, requireRole } = require('../middleware/auth');

// All routes require auth
router.use(authMiddleware);

// GET /api/users - list all users for this business
router.get('/', requireRole('owner', 'admin', 'manager', 'sales'), async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('users')
      .select('id, first_name, last_name, username, email, role, status, last_login, commission_on, commission_method, commission_percent, commission_per_unit, commission_min_cap_on, commission_min_cap, created_at')
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Get users error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/users - create new user
router.post('/', requireRole('owner', 'admin'), async (req, res) => {
  try {
    const { firstName, lastName, email, username, password, role, commission } = req.body;

    if (!firstName || !email || !username || !password || !role) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const validRoles = ['admin', 'manager', 'sales', 'stockkeeper', 'delivery', 'accountant'];
    if (!validRoles.includes(role)) {
      
      return res.status(400).json({ error: 'Invalid role' });
    }
    
    // Check user limit by plan
    const { data: cp } = await supabase
      .from('client_packages')
      .select('package_name')
      .eq('business_id', req.businessId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const userLimits = { basic: 3, nova: 7, monthly2k: 3, monthly5k: 7, stellar: Infinity, unlimited: Infinity };
    const plan = (cp?.package_name || 'basic').toLowerCase().replace(/\s*\(.*\)/, '').trim();
    const limit = userLimits[plan] ?? 3;

    const { count: userCount } = await supabase
      .from('users')
      .select('*', { count: 'exact', head: true })
      .eq('business_id', req.businessId);

    if (userCount >= limit) {
      return res.status(403).json({ error: `Your plan allows only ${limit} users. Upgrade to add more.` });
    }
    // Check username globally unique
const { data: existingUsername } = await supabase
  .from('users')
  .select('id')
  .eq('username', username.toLowerCase().trim())
  .single();

if (existingUsername) {
  return res.status(409).json({ error: 'Username already taken' });
}

// Check email globally unique
const { data: existingEmail } = await supabase
  .from('users')
  .select('id')
  .eq('email', email.toLowerCase().trim())
  .single();

if (existingEmail) {
  return res.status(409).json({ error: 'Email already in use' });
}

    const passwordHash = await bcrypt.hash(password, 10);

    const { data, error } = await supabase
      .from('users')
      .insert({
        business_id: req.businessId,
        first_name: firstName.trim(),
        last_name: lastName ? lastName.trim() : '',
        email: email.toLowerCase().trim(),
        username: username.toLowerCase().trim(),
        password_hash: passwordHash,
        role,
        commission_on: commission?.on || false,
        commission_method: commission?.method || 'percent',
        commission_percent: commission?.percent || 0,
        commission_per_unit: commission?.perUnit || 0,
        commission_min_cap_on: commission?.minCapOn || false,
        commission_min_cap: commission?.minCap || 0
      })
      .select('id, first_name, last_name, username, role, status, created_at')
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    console.error('Create user error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/users/profile - update own profile
router.put('/profile', async (req, res) => {
  try {
    const { firstName, lastName, phone, employeeId } = req.body;
    const { error } = await supabase.from('users').update({
    first_name: firstName,
    last_name: lastName,
    phone: phone || null,
    employee_id: employeeId || null,
    updated_at: new Date().toISOString()
    }).eq('id', req.user.id);
    if (error) return res.status(500).json({ error: error.message });
    const { data: updatedUser } = await supabase.from('users').select('*').eq('id', req.user.id).single();
    res.json({ success: true, user: updatedUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/users/profile-info
router.get('/profile-info', async (req, res) => {
  try {
    const { data: user } = await supabase.from('users').select('id, email').eq('id', req.user.id).single();
    res.json(user);
  } catch(err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/users/:id - update user
router.put('/:id', requireRole('owner', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { firstName, lastName, username, email, role, status, commission, newPassword } = req.body;

    // Verify user belongs to this business
    const { data: existing } = await supabase
      .from('users')
      .select('id, role')
      .eq('id', id)
      .eq('business_id', req.businessId)
      .single();

    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Cannot change owner role
    if (existing.role === 'owner' && role && role !== 'owner') {
      return res.status(403).json({ error: 'Cannot change owner role' });
    }
    if (email) {
    const { data: emailCheck } = await supabase
    .from('users')
    .select('id')
    .eq('email', email.toLowerCase().trim())
    .eq('business_id', req.businessId)
    .neq('id', id)
    .single();
    if (emailCheck) return res.status(400).json({ error: 'Email already in use' });
    }
    const updateData = {
      updated_at: new Date().toISOString()
    };

    if (firstName) updateData.first_name = firstName.trim();
    if (lastName) updateData.last_name = lastName.trim();
    if (email) updateData.email = email.toLowerCase().trim();
    if (username) updateData.username = username.toLowerCase().trim();
    if (role) updateData.role = role;
    if (status !== undefined) updateData.status = status;
    if (commission) {
      updateData.commission_on = commission.on;
      updateData.commission_method = commission.method;
      updateData.commission_percent = commission.percent;
      updateData.commission_per_unit = commission.perUnit;
      updateData.commission_min_cap_on = commission.minCapOn;
      updateData.commission_min_cap = commission.minCap;
    }

    if (newPassword) {
      if (newPassword.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      }
      updateData.password_hash = await bcrypt.hash(newPassword, 10);
    }

    const { data, error } = await supabase
      .from('users')
      .update(updateData)
      .eq('id', id)
      .eq('business_id', req.businessId)
      .select('id, first_name, last_name, username, email, role, status, commission_on, commission_method, commission_percent, commission_per_unit, commission_min_cap_on, commission_min_cap')
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/users/:id - delete user
router.delete('/:id', requireRole('owner', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;

    // Cannot delete yourself
    if (id === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }

    // Verify user belongs to this business and is not owner
    const { data: existing } = await supabase
      .from('users')
      .select('id, role')
      .eq('id', id)
      .eq('business_id', req.businessId)
      .single();

    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (existing.role === 'owner') {
      return res.status(403).json({ error: 'Cannot delete the owner account' });
    }

    const { error } = await supabase
      .from('users')
      .delete()
      .eq('id', id)
      .eq('business_id', req.businessId);

    if (error) throw error;
    res.json({ message: 'User deleted' });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

async function sendPasswordReset() {
  const email = document.getElementById('pf-reset-email').value;
  if (!email) return alert('Enter your email first');

  const btn = event.target.closest('button');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = 'Sending...';

  try {
    const res = await fetch('https://api.galaxylive.lk/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });

    const data = await res.json();
    alert(data.message || 'Reset link sent! Check your email.');
  } catch (err) {
    alert('Failed to send reset link. Try again.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

module.exports = router;
