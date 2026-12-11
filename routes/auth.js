const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const supabase = require('../config/supabase');
const { authMiddleware } = require('../middleware/auth');

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body;

    if (!login || !password) {
      return res.status(400).json({ error: 'Username/email and password are required' });
    }

    // Find user by username OR email (globally)
    const loginValue = login.toLowerCase().trim();
    const { data: user, error } = await supabase
      .from('users')
      .select('*')
      .or(`username.eq.${loginValue},email.eq.${loginValue}`)
      .single();

    if (error || !user) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    if (!user.status) {
      return res.status(403).json({ error: 'Your account has been disabled. Contact your admin.' });
    }

    // Check password
    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    // Record last login time (does not block or slow the login)
    supabase.from('users').update({ last_login: new Date().toISOString() }).eq('id', user.id).then(() => {}, () => {});

    // Check business status
    const { data: business } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', user.business_id)
      .single();

    if (!business) {
    return res.status(403).json({ error: 'Business not found.' });
    }
    if (business.is_blocked) {
    return res.status(403).json({ error: 'Account is blocked. Contact KNOX support.', isBlocked: true, business });
    }

    // Generate JWT
    const token = jwt.sign(
      { userId: user.id, businessId: user.business_id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        role: user.role,
        businessId: user.business_id,
        avatar_url: user.avatar_url || null,
        phone: user.phone || null,
        employee_id: user.employee_id || null,
      },
        business: {
        id: business.id,
        name: business.name,
        category: business.category,
        address: business.address,
        phone: business.phone,
        logo_url: business.logo_url,
        is_active: business.is_active
      }
  });

  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
// GET /api/auth/me - check current session business status
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('id, name, category, address, phone, logo_url, is_blocked, is_active, created_at')
      .eq('id', req.user.businessId)
      .single();
    if (error || !business) return res.status(404).json({ error: 'Business not found', debug: error?.message, businessId: req.user.businessId });
    if (business.is_blocked) { return res.json({ business, isBlocked: true }); }

// Get next due date from client_packages
const { data: cp } = await supabase
  .from('client_packages')
  .select('next_due_date, package_name, billing_cycle')
  .eq('business_id', business.id)
  .order('created_at', { ascending: false })
  .limit(1)
  .single();
res.json({ business, nextDueDate: cp?.next_due_date || null, plan: cp?.package_name?.toLowerCase() || 'basic', billing_cycle: cp?.billing_cycle || 'monthly' });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

const crypto = require('crypto');
const nodemailer = require('nodemailer');

// Forgot Password
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const { data: user } = await supabase
      .from('users')
      .select('id, email, first_name, username')
      .eq('email', email)
      .single();

    if (!user) {
      return res.json({ message: 'If that email exists, a reset link was sent.' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 3600000);

    await supabase
      .from('users')
      .update({ reset_token: token, reset_token_expires: expires })
      .eq('id', user.id);

    const resetURL = `${process.env.FRONTEND_URL}?reset=${token}`;

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
      }
    });

    await transporter.sendMail({
      from: `"Galaxy" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: 'Reset your Galaxy password',
      html: `
        <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;">
          <h2>Password Reset</h2>
          <p>Hi ${user.first_name || 'there'},</p>
          <p>Your username: <strong>${user.username}</strong></p>
          <p>Click below to reset your password. Link expires in 1 hour.</p>
          <a href="${resetURL}" style="display:inline-block;padding:12px 24px;background:#e8441a;color:#fff;text-decoration:none;border-radius:8px;">Reset Password</a>
          <p style="margin-top:20px;color:#666;">If you didn't request this, ignore this email.</p>
        </div>
      `
    });

    res.json({ message: 'If that email exists, a reset link was sent.' });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Failed to send reset email' });
  }
});

// Reset Password
router.post('/reset-password', async (req, res) => {
  try {
    const { token, password } = req.body;

    if (!token || !password) {
      return res.status(400).json({ error: 'Token and password are required' });
    }

    const { data: user } = await supabase
      .from('users')
      .select('id, reset_token_expires')
      .eq('reset_token', token)
      .single();

    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired reset token' });
    }

    if (new Date() > new Date(user.reset_token_expires)) {
      return res.status(400).json({ error: 'Reset token has expired' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const { error: updateError } = await supabase
    .from('users')
    .update({
      password_hash: hashedPassword,
      reset_token: null,
      reset_token_expires: null
    })
    .eq('id', user.id);

    if (updateError) {
    return res.status(500).json({ error: 'Failed to update password' });
    }

    res.json({ message: 'Password reset successful' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Password reset failed' });
  }
});

// GET /api/auth/setup-fee — get client's own setup fee record
router.get('/setup-fee', authMiddleware, async (req, res) => {
  try {
    const businessId = req.user.businessId;
    const { data, error } = await supabase
      .from('client_setup_fees')
      .select('*')
      .eq('business_id', businessId)
      .single();
    if (error) throw error;
    res.json(data);
  } catch(err) {
    console.error('Setup fee fetch error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});


// GET /api/auth/invoices — get client's own paid invoices
router.get('/invoices', authMiddleware, async (req, res) => {
  try {
    const businessId = req.user.businessId;
    const { data, error } = await supabase
      .from('client_invoices')
      .select('*')
      .eq('business_id', businessId)
      .order('paid_date', { ascending: false });
    if (error) throw error;
    res.json(data);
  } catch(err) {
    console.error('Invoices fetch error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

module.exports = router;
