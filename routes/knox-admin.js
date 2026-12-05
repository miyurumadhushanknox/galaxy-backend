/**
 * KNOX Admin Routes
 * Used by the KNOX Client Manager dashboard — protected by KNOX_ADMIN_KEY header
 * All routes: /api/knox-admin/...
 */

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const supabase = require('../config/supabase');

// Email PDF Send
const PDFDocument = require('pdfkit');
const nodemailer = require('nodemailer');
const transporter = nodemailer.createTransport({ service:'gmail', auth:{ user:process.env.EMAIL_USER, pass:process.env.EMAIL_PASS }});

function generateInvoicePDF(invNum, bizName, amount, method, description, date) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(20).fillColor('#18182b').text('Galaxy Invoice', { align: 'left' });
    doc.moveDown(0.5);
    doc.fontSize(11).fillColor('#9090b8').text('KNOX · Galaxy Stock Management System');
    doc.moveDown(1);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#e4e4f0').stroke();
    doc.moveDown(1);
    const row = (label, value) => {
      doc.fillColor('#9090b8').fontSize(10).text(label, 50, doc.y, { continued: true, width: 150 });
      doc.fillColor('#18182b').text(value, { align: 'left' });
      doc.moveDown(0.5);
    };
    row('Invoice No', invNum);
    row('Business', bizName);
    row('Description', description);
    row('Amount', 'LKR ' + amount.toLocaleString());
    row('Method', method);
    row('Date', date);
    doc.moveDown(1);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#e4e4f0').stroke();
    doc.moveDown(1);
    doc.fontSize(10).fillColor('#9090b8').text('Thank you for your payment.', { align: 'center' });
    doc.end();
  });
}

// Middleware: verify KNOX admin key
function requireKnoxKey(req, res, next) {
  const key = req.headers['x-knox-admin-key'];
  if (!key || key !== process.env.KNOX_ADMIN_KEY) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}
router.use(requireKnoxKey);

// ═══════════════════════════════════════════════════
// GET /api/knox-admin/ping — quick connectivity test
// ═══════════════════════════════════════════════════
router.get('/ping', async (req, res) => {
  try {
    // Test DB connection by querying businesses table columns
    const { data, error } = await supabase
      .from('businesses')
      .select('id, knox_contact')
      .limit(1);

    if (error) {
      return res.json({
        ok: false,
        backend: true,
        db: false,
        error: error.message,
        hint: 'Run knox-admin-migration.sql in Supabase SQL Editor — the knox_* columns are missing.'
      });
    }

    res.json({ ok: true, backend: true, db: true, message: 'All good!' });
  } catch (err) {
    res.json({ ok: false, backend: true, db: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════════
// GET /api/knox-admin/clients — list all businesses
// ═══════════════════════════════════════════════════
router.get('/clients', async (req, res) => {
  try {
    const { data: businesses, error } = await supabase
      .from('businesses')
      .select('id, name, category, address, phone, owner_email, is_active, is_blocked, created_at, knox_contact, client_packages(id, start_date, trial, trial_ends_at, knox_sub_payments, knox_sub_amounts, knox_notes, is_active, package_id, next_due_date, packages(id, key, name, billing_cycle, price)), client_setup_fees(id, setup_fee_method, first_payment, second_payment, third_payment, fourth_payment, payment_log)')
      .order('created_at', { ascending: false });

    if (error) throw error;

    // Fetch owner usernames from users table
    const { data: users } = await supabase
    .from('users')
    .select('business_id, username, email')
    .eq('role', 'owner');

    const usersMap = {};
    (users || []).forEach(u => { usersMap[u.business_id] = u; });
    const result = (businesses || []).map(b => ({ ...b, owner_username: usersMap[b.id]?.username || '', owner_email: usersMap[b.id]?.email || b.owner_email || '' }));
    
    // Calculate and save next_due_date for all clients
    for (const b of (result || [])) {
      const cp = b.client_packages?.[0];
      if (cp?.start_date) {
        var start = new Date(cp.start_date);
        var isYearly = cp.packages?.key && cp.packages.key.indexOf('yearly') !== -1;
    var now = new Date();
    var candidate;
    if (isYearly) {
      candidate = new Date(start.getFullYear() + 1, start.getMonth(), start.getDate());
      while (candidate <= now) candidate = new Date(candidate.getFullYear() + 1, candidate.getMonth(), candidate.getDate());
    } else {
      candidate = new Date(now.getFullYear(), now.getMonth(), start.getDate());
      var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      if (candidate < today) candidate = new Date(now.getFullYear(), now.getMonth() + 1, start.getDate());
    }
    }
    }

    res.json({ clients: result || [] });
    
  } catch (err) {
    console.error('Knox list clients error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ═══════════════════════════════════════════════════
// POST /api/knox-admin/clients — register new business (client)
// ═══════════════════════════════════════════════════
router.post('/clients', async (req, res) => {
  try {
    const {
      businessName, category, address, phone,
      plan, start, setupMethod, trial, logoUrl,
      timezone, dateFormat, timeFormat, currency,
      ownerFirstName, ownerLastName, ownerEmail, ownerUsername, ownerPassword
    } = req.body;

    if (!businessName || !phone || !ownerUsername || !ownerPassword) {
      return res.status(400).json({ error: 'businessName, phone, ownerUsername and ownerPassword are required' });
    }

    // Create business
    const { data: business, error: bizError } = await supabase
      .from('businesses')
      .insert({
      name: businessName.trim(),
      phone: phone.trim(),
      owner_email: null,
      category: category ? category.trim() : null,
      address: address ? address.trim() : null,
      logo_url: logoUrl || null,
      is_active: true,
      is_blocked: false,
      knox_contact: ''
      })
      .select()
      .single();

    if (bizError) throw bizError;

    // Check duplicate username
    const { data: existingUsername } = await supabase
      .from('users')
      .select('id')
      .eq('username', ownerUsername.toLowerCase().trim())
      .maybeSingle();

    if (existingUsername) {
      await supabase.from('businesses').delete().eq('id', business.id);
      return res.status(409).json({ error: 'Username already taken. Choose a different username.' });
    }

    // Check duplicate email
    if (ownerEmail) {
      const { data: existingEmail } = await supabase
        .from('businesses')
        .select('id')
        .eq('owner_email', ownerEmail.toLowerCase().trim())
        .maybeSingle();

      if (existingEmail) {
        await supabase.from('businesses').delete().eq('id', business.id);
        return res.status(409).json({ error: 'Email already registered. Use a different email.' });
      }
    }

    // Create owner user
    const passwordHash = await bcrypt.hash(ownerPassword, 10);
    const { error: userError } = await supabase
      .from('users')
      .insert({
        business_id: business.id,
        first_name: (ownerFirstName || businessName).trim(),
        last_name: ownerLastName ? ownerLastName.trim() : '',
        username: ownerUsername.toLowerCase().trim(),
        password_hash: passwordHash,
        role: 'owner',
        status: true,
        email: ownerEmail ? ownerEmail.toLowerCase().trim() : null
      });

    if (userError) throw userError;


    // Link client package
    const { data: pkg } = await supabase.from('packages').select('id, name, billing_cycle').eq('key', plan || 'monthly2k').single();
    if (pkg) {
      const trialEndsAt = trial ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
      await supabase.from('client_packages').insert({
        business_id: business.id,
        package_id: pkg.id,
        package_name: pkg.name,
        billing_cycle: pkg.billing_cycle,
        business_name: businessName,
        start_date: start || new Date().toISOString().slice(0, 10),
        trial: trial || false,
        trial_ends_at: trialEndsAt,
        next_due_date: (() => {
          const base = trial ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) : new Date(start || Date.now());
          if (pkg.billing_cycle === 'yearly') base.setFullYear(base.getFullYear() + 1);
          else if (pkg.billing_cycle === 'per_order') { base.setMonth(base.getMonth() + 1); base.setDate(1); }
          else base.setMonth(base.getMonth() + 1);
          return base.toISOString().slice(0, 10);
        })(),
        knox_sub_payments: {},
        knox_sub_amounts: {},
        knox_notes: ''
      });
    }

    // Default settings
    await supabase.from('business_settings').insert({ business_id: business.id, timezone: timezone || 'Asia/Colombo', date_format: dateFormat || 'DD.MM.YYYY', time_format: timeFormat || '24hr', currency: currency || 'LKR' });
    await supabase.from('delivery_methods').insert([
      { business_id: business.id, name: 'No Delivery', price: 0, sort_order: 0 },
      { business_id: business.id, name: 'Koombiyo', price: 400, sort_order: 1 }
    ]);
    await supabase.from('payment_methods').insert([
      { business_id: business.id, name: 'Cash', sort_order: 0 },
      { business_id: business.id, name: 'Bank Transfer', sort_order: 1 }
    ]);

    // Create setup fee record
    const isFull = (setupMethod || 'full') === 'full';
    await supabase.from('client_setup_fees').insert({
      business_id: business.id,
      setup_fee_method: isFull ? 'full' : 'installment',
      first_payment: true, first_payment_price: 5000,
      second_payment: isFull ? true : false, second_payment_price: isFull ? 5000 : 0,
      third_payment: isFull ? true : false, third_payment_price: isFull ? 5000 : 0,
      fourth_payment: isFull ? true : false, fourth_payment_price: isFull ? 5000 : 0,
      payment_log: [
  {payment:1, amount:5000, paid:true, at: new Date().toISOString()},
  {payment:2, amount:5000, paid:isFull ? true : false, at: isFull ? new Date().toISOString() : null},
  {payment:3, amount:5000, paid:isFull ? true : false, at: isFull ? new Date().toISOString() : null},
  {payment:4, amount:5000, paid:isFull ? true : false, at: isFull ? new Date().toISOString() : null}
  ]
    });
    // Insert into client_invoices for full setup fee payment
    if(isFull) {
    const invNum = 'SF-' + (business.id||'').slice(0,6).toUpperCase() + '-0';
    const { error: invErr } = await supabase.from('client_invoices').upsert({
          business_id: business.id,
          business_name: business.name || '',
          client_package_id: business.client_package_id || null,
          invoice_number: invNum,
          amount: 20000,
          paid_date: new Date().toISOString(),
          payment_method: 'full',
          status: 'paid',
          notes: 'Setup Fee Full Payment',
          billing_cycle: 'one-time'
        }, { onConflict: 'invoice_number' });
    if(invErr) console.error('client_invoices upsert error:', invErr);
    else console.log('client_invoices saved OK:', invNum);
      }

// Send Setup invoice email
try {
  const { data: ownerUser } = await supabase.from('users').select('email').eq('business_id', business.id).single();
  if(ownerUser?.email) {
    const invLabel = isFull ? 'Full Payment' : 'Installment 1 of 4';
    const invNum = isFull ? 'SF-'+(business.id||'').slice(0,6).toUpperCase()+'-0' : 'SF-'+(business.id||'').slice(0,6).toUpperCase()+'-1';
    const pdfBuffer = await generateInvoicePDF(invNum, business.name, isFull?20000:5000, isFull?'Full':'Installment', 'Galaxy System - Setup Fee (' + invLabel + ')', new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}));
    await transporter.sendMail({
      from: `"Galaxy" <${process.env.EMAIL_USER}>`,
      to: ownerUser.email,
      subject: `Galaxy Invoice - Setup Fee ${invLabel}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px;border:1px solid #e4e4f0;border-radius:12px">
        <img src="https://aiqckirrpuokgbvfndte.supabase.co/storage/v1/object/public/system-assets/Logo%20package.png" style="height:48px;margin-bottom:16px;display:block">
        <h2 style="color:#18182b">Galaxy Invoice</h2>
        <p>Hi ${business.name},</p>
        <p>Thank you for your payment. Here are your invoice details:</p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0">
          <tr><td style="padding:8px 0;color:#9090b8">Invoice No</td><td style="padding:8px 0;font-weight:600">${invNum}</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Description</td><td style="padding:8px 0">Galaxy System - Setup Fee (${invLabel})</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Amount</td><td style="padding:8px 0;font-weight:600">LKR ${isFull?'20,000':'5,000'}</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Method</td><td style="padding:8px 0">${isFull?'Full':'Installment'}</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Date</td><td style="padding:8px 0">${new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'})}</td></tr>
        </table>
        <p style="color:#9090b8;font-size:12px">KNOX · Galaxy Stock Management System</p>
      </div>`,
      attachments: [{ filename: invNum + '.pdf', content: pdfBuffer }],
    });
  }
} catch(emailErr) { console.error('Invoice email error:', emailErr); }

    if(!isFull) {
        const invNum = 'SF-' + (business.id||'').slice(0,6).toUpperCase() + '-1';
        await supabase.from('client_invoices').upsert({
          business_id: business.id,
          business_name: business.name || '',
          client_package_id: business.client_package_id || null,
          invoice_number: invNum,
          amount: 5000,
          paid_date: new Date().toISOString(),
          payment_method: 'installment',
          status: 'paid',
          notes: 'Setup Fee Installment Payment 1 of 4',
          billing_cycle: 'one-time'
        }, { onConflict: 'invoice_number' });
      }
    res.status(201).json({ client: business });
    } catch (err) {
    console.error('Knox create client error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
     }
    });

// ═══════════════════════════════════════════════════
// PUT /api/knox-admin/clients/:id — update client details / billing
// ═══════════════════════════════════════════════════
router.put('/clients/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = {};
    const allowed = [
      'name', 'phone', 'owner_email', 'is_active', 'is_blocked',
      'trial_ends_at', 'knox_contact',
      'knox_sub_payments', 'knox_sub_amounts', 'knox_notes', 'knox_outstanding'
    ];

    const fieldMap = {
      businessName: 'name', phone: 'phone', email: 'owner_email',
      isActive: 'is_active', isBlocked: 'is_blocked',
      trialEndsAt: 'trial_ends_at', contact: 'knox_contact',
      subPayments: 'knox_sub_payments',
      subAmounts: 'knox_sub_amounts', notes: 'knox_notes', outstanding: 'knox_outstanding'
    };

    Object.entries(req.body).forEach(([key, val]) => {
      const col = fieldMap[key] || key;
      if (allowed.includes(col)) updates[col] = val;
    });

    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    const { data, error } = await supabase
      .from('businesses')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;

    // Update owner user's email/username if provided
    const { ownerEmail, ownerUsername } = req.body;
    if (ownerEmail || ownerUsername) {
      // Check duplicate username
      if (ownerUsername) {
        const { data: existingUsername } = await supabase
          .from('users')
          .select('id')
          .eq('username', ownerUsername.toLowerCase().trim())
          .neq('business_id', id)
          .maybeSingle();
        if (existingUsername) return res.status(409).json({ error: 'Username already taken. Choose a different username.' });
      }
      // Check duplicate email
      if (ownerEmail) {
        const { data: existingEmail } = await supabase
          .from('users')
          .select('id')
          .eq('email', ownerEmail.toLowerCase().trim())
          .neq('business_id', id)
          .maybeSingle();
        if (existingEmail) return res.status(409).json({ error: 'Email already registered. Use a different email.' });
      }

      const userUpdates = {};
      if (ownerEmail) userUpdates.email = ownerEmail.toLowerCase().trim();
      if (ownerUsername) userUpdates.username = ownerUsername.toLowerCase().trim();

      const { error: userError } = await supabase
        .from('users')
        .update(userUpdates)
        .eq('business_id', id);

      if (userError) throw userError;
    }

    // Calculate and save next_due_date
    if (false) {
      var start = new Date(data.knox_start_date);
      var isYearly = data.plan && data.plan.indexOf('yearly') !== -1;
      var now = new Date();
      var candidate;
      if (isYearly) {
        candidate = new Date(start.getFullYear() + 1, start.getMonth(), start.getDate());
        while (candidate <= now) candidate = new Date(candidate.getFullYear() + 1, candidate.getMonth(), candidate.getDate());
      } else {
        candidate = new Date(now.getFullYear(), now.getMonth(), start.getDate());
        var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        if (candidate < today) candidate = new Date(now.getFullYear(), now.getMonth() + 1, start.getDate());
      }
    }

    res.json({ client: data });
  } catch (err) {
    console.error('Knox update client error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PATCH /api/knox-admin/setup-fee/:id — update payment_log
router.patch('/setup-fee/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { payment_log, payment_index } = req.body;
    const { data, error } = await supabase
      .from('client_setup_fees')
      .update({
        payment_log,
        ...(payment_index === 0 && { first_payment: true, first_payment_price: 5000 }),
        ...(payment_index === 1 && { second_payment: true, second_payment_price: 5000 }),
        ...(payment_index === 2 && { third_payment: true, third_payment_price: 5000 }),
        ...(payment_index === 3 && { fourth_payment: true, fourth_payment_price: 5000 }),
      })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    // Insert into client_invoices for setup fee payment
      const priceCols = ['first_payment_price','second_payment_price','third_payment_price','fourth_payment_price'];
      const invNum = 'SF-' + (data.business_id||'').slice(0,6).toUpperCase() + '-' + (payment_index+1);
      const { data: bizData } = await supabase.from('businesses').select('name, client_package_id').eq('id', data.business_id).single();
      await supabase.from('client_invoices').upsert({
        business_id: data.business_id,
        business_name: bizData?.name || '',
        client_package_id: bizData?.client_package_id || null,
        invoice_number: invNum,
        amount: data[priceCols[payment_index]] || 5000,
        paid_date: new Date().toISOString(),
        payment_method: data.setup_fee_method || 'Setup Fee',
        status: 'paid',
        notes: 'Setup Fee Payment ' + (payment_index+1) + ' of 4',
        billing_cycle: 'one-time'
        }, { onConflict: 'invoice_number' });

// Send Setup invoice email
try {
  const { data: ownerUser } = await supabase.from('users').select('email').eq('business_id', data.business_id).single();
  if(ownerUser?.email) {
    const pdfBuffer = await generateInvoicePDF(invNum, bizData?.name||'', 5000, 'Installment', 'Galaxy System - Setup Fee Installment ' + (payment_index+1) + ' of 4', new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}));
    await transporter.sendMail({
      from: `"Galaxy" <${process.env.EMAIL_USER}>`,
      to: ownerUser.email,
      subject: `Galaxy Invoice - Setup Fee Installment ${payment_index+1} of 4`,
      html: `<div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px;border:1px solid #e4e4f0;border-radius:12px">
        <img src="https://aiqckirrpuokgbvfndte.supabase.co/storage/v1/object/public/system-assets/Logo%20package.png" style="height:48px;margin-bottom:16px;display:block">
        <h2 style="color:#18182b">Galaxy Invoice</h2>
        <p>Hi ${bizData?.name || ''},</p>
        <p>Thank you for your payment. Here are your invoice details:</p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0">
          <tr><td style="padding:8px 0;color:#9090b8">Invoice No</td><td style="padding:8px 0;font-weight:600">${invNum}</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Description</td><td style="padding:8px 0">Galaxy System - Setup Fee Installment ${payment_index+1} of 4</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Amount</td><td style="padding:8px 0;font-weight:600">LKR 5,000</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Method</td><td style="padding:8px 0">Installment</td></tr>
          <tr><td style="padding:8px 0;color:#9090b8">Date</td><td style="padding:8px 0">${new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'})}</td></tr>
        </table>
        <p style="color:#9090b8;font-size:12px">KNOX · Galaxy Stock Management System</p>
      </div>`,
      attachments: [{ filename: invNum + '.pdf', content: pdfBuffer }],
    });
  }
} catch(emailErr) { console.error('Invoice email error:', emailErr); }

    res.json(data);
  } catch(err) {
    console.error('Setup fee update error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

// ──────────────────────────────────────────
// POST /api/knox-admin/clients/:id/cancel-trial
// ──────────────────────────────────────────
router.post('/clients/:id/cancel-trial', async (req, res) => {
  try {
    const { id } = req.params;
    const { error } = await supabase
      .from('businesses')
      .update({ trial_ends_at: new Date().toISOString(), is_blocked: true })
      .eq('id', id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    console.error('Knox cancel trial error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

// ──────────────────────────────────────────
// POST /api/knox-admin/clients/:id/activate-plan
// ──────────────────────────────────────────
router.post('/clients/:id/activate-plan', async (req, res) => {
    try {
    const { id } = req.params;
    const { plan } = req.body;
    if (!plan) return res.status(400).json({ error: 'Plan is required' });

    // Get current package info before changing
    const { data: currentPkg } = await supabase
      .from('client_packages')
      .select('package_id, package_history, packages(name, billing_cycle)')
      .eq('business_id', id)
      .eq('is_active', true)
      .single();

    // Append current plan to history before switching
    const history = currentPkg?.package_history || [];
    if (currentPkg?.package_id) {
      history.push({
        package_id: currentPkg.package_id,
        package_name: currentPkg.packages?.name || null,
        billing_cycle: currentPkg.packages?.billing_cycle || null,
        changed_at: new Date().toISOString().split('T')[0]
      });
    }

    // Look up package UUID from key
    const { data: pkgData } = await supabase
      .from('packages')
      .select('id, name, billing_cycle')
      .eq('key', plan)
      .single();
    if (!pkgData) throw new Error('Package not found: ' + plan);

    // Update client_packages with new plan and history
    await supabase
      .from('client_packages')
      .update({ package_id: pkgData.id, package_history: history, package_name: pkgData.name, billing_cycle: pkgData.billing_cycle })
      .eq('business_id', id)
      .eq('is_active', true);

    const { data, error } = await supabase
      .from('businesses')
      .update({ is_blocked: false, is_active: true })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    res.json({ client: data });
  } catch (err) {
    console.error('Knox activate plan error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

// ═══════════════════════════════════════════════════
// GET /api/knox-admin/stats — dashboard summary stats
// ═══════════════════════════════════════════════════
router.get('/stats', async (req, res) => {
  try {
    const { data: businesses, error } = await supabase
      .from('businesses')
      .select('id, plan, is_active, is_blocked, trial_ends_at, knox_sub_payments, knox_sub_amounts, created_at');

    if (error) throw error;

    const now = new Date();
    const thisMonth = now.toISOString().slice(0, 7);

    let totalClients = businesses.length;
    let activeClients = 0, trialClients = 0, blockedClients = 0;
    let collectedThisMonth = 0, totalOutstanding = 0;

    const PLAN_AMOUNTS = {
      monthly2k: 2000, monthly5k: 5000,
      yearly2k: 20000, yearly5k: 50000,
      unlimited: null
    };
    const SETUP_FEES = {
      monthly2k: 20000, monthly5k: 20000,
      yearly2k: 40000, yearly5k: 70000,
      unlimited: 20000
    };

    businesses.forEach(b => {
      const isTrial = b.trial_ends_at && new Date(b.trial_ends_at) > now && !b.is_blocked;
      const isBlocked = b.is_blocked;
      const isActive = b.is_active && !isBlocked && !isTrial;

      if (isBlocked) blockedClients++;
      else if (isTrial) trialClients++;
      else if (isActive) activeClients++;

      const planAmt = PLAN_AMOUNTS[b.plan];
      const setupFee = SETUP_FEES[b.plan] || 20000;
      const setupPaid = b.client_setup_fees?.[0] ? [
        b.client_setup_fees[0].first_payment||false, 
        b.client_setup_fees[0].second_payment||false, 
        b.client_setup_fees[0].third_payment||false, 
        b.client_setup_fees[0].fourth_payment||false] : [false,false,false,false];
      const subPayments = b.knox_sub_payments || {};
      const subAmounts = b.knox_sub_amounts || {};

      // Outstanding setup
      const unpaidInstall = setupPaid.filter(p => !p).length;
      totalOutstanding += (setupFee / 4) * unpaidInstall;

      // This month subscription
      if (planAmt && subPayments[thisMonth]) collectedThisMonth += planAmt;
      // Outstanding subscription (unpaid months)
      Object.keys(subPayments).forEach(key => {
        if (!subPayments[key]) {
          totalOutstanding += subAmounts[key] || planAmt || 0;
        }
      });
    });

    res.json({
      totalClients, activeClients, trialClients, blockedClients,
      collectedThisMonth, totalOutstanding
    });
  } catch (err) {
    console.error('Knox stats error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ═══════════════════════════════════════════════════
// GET /api/knox-admin/announcements — get current announcements & notifications
// ═══════════════════════════════════════════════════
router.get('/announcements', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('knox_announcements')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (error && error.code !== 'PGRST116') throw error;

    res.json({
      announcements: data?.images || [null, null, null, null, null],
      notifications: data?.notifications || []
    });
  } catch (err) {
    res.json({ announcements: [null, null, null, null, null], notifications: [] });
  }
});

// ═══════════════════════════════════════════════════
// PUT /api/knox-admin/announcements — save announcements & notifications
// ═══════════════════════════════════════════════════
router.put('/announcements', async (req, res) => {
  try {
    const { announcements, notifications } = req.body;

    // Upsert into a single-row table
    const { error } = await supabase
      .from('knox_announcements')
      .upsert({ id: 1, images: announcements, notifications, updated_at: new Date().toISOString() });

    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    console.error('Knox save announcements error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
// ——————————————————————————————————————
// DELETE /api/knox-admin/clients/:id — delete a client and all their data
// ——————————————————————————————————————
router.delete('/clients/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const tables = [
      'order_items','orders','products','categories',
      'delivery_methods','payment_methods','business_settings','users'
    ];
    for (const table of tables) {
      await supabase.from(table).delete().eq('business_id', id);
    }
    const { error } = await supabase.from('businesses').delete().eq('id', id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    console.error('Knox delete client error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
// GET /api/knox-admin/orders?business_id=xxx
router.get('/orders', async (req, res) => {
  try {
    const { business_id, limit = 9999 } = req.query;
    if(!business_id) return res.status(400).json({ error: 'business_id required' });
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .eq('business_id', business_id)
      .limit(parseInt(limit));
    if(error) throw error;
    res.json(data);
  } catch(err) {
    console.error('Knox admin get orders error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Client Invoices ──────────────────────────────────────────
// GET /api/knox/clients/:id/invoices
router.get('/clients/:id/invoices', async (req, res) => {
  const { data, error } = await supabase
    .from('client_invoices')
    .select('*')
    .eq('business_id', req.params.id)
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// POST /api/knox/clients/:id/invoices
router.post('/clients/:id/invoices', async (req, res) => {
  const { business_name, invoice_number, amount, billing_cycle, period_start, period_end, due_date, notes } = req.body;
  const { data, error } = await supabase
    .from('client_invoices')
    .insert({ business_id: req.params.id, business_name, invoice_number, amount, billing_cycle, period_start, period_end, due_date, status: 'unpaid', notes })
    .select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// PUT /api/knox/invoices/:id/pay
router.put('/invoices/:id/pay', async (req, res) => {
  const { payment_method } = req.body;
  const { data, error } = await supabase
    .from('client_invoices')
    .update({ status: 'paid', paid_date: new Date().toISOString(), payment_method })
    .eq('id', req.params.id)
    .select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// POST /api/knox-admin/run-billing
router.post('/run-billing', async (req, res) => {
  const { generateInvoices } = require('../cron/billing-sync');
  await generateInvoices();
  res.json({ ok: true, message: 'Invoice generation complete' });
});

// POST /api/knox-admin/update-due-history
router.post('/update-due-history', async (req, res) => {
  const { updateDueDateHistory } = require('../cron/billing-sync');
  await updateDueDateHistory();
  res.json({ ok: true });
});

module.exports = router;
