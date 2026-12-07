const supabase = require('../config/supabase');
const { sendAccountBlockedEmail } = require('../email');

const PLANS = {
  monthly2k: { type: 'monthly', amount: 2000 },
  monthly5k: { type: 'monthly', amount: 5000 },
  yearly2k: { type: 'yearly', amount: 20000 },
yearly5k: { type: 'yearly', amount: 50000 },
  unlimited: { type: 'perorder', amount: 7 },
};

async function syncAllBilling() {
  console.log('⏰ Billing sync started:', new Date().toISOString());
  try {
    const { data: businesses, error } = await supabase
      .from('businesses')
      .select('id, knox_start_date, knox_setup_paid, knox_sub_payments, knox_sub_amounts, client_packages(is_active, packages(key, billing_cycle))');
    if (error) throw error;

    for (const biz of businesses) {
      const setupPaid = biz.knox_setup_paid || [false, false, false, false];
      let setupOutstanding = 0;
      setupPaid.forEach(p => { if (!p) setupOutstanding += 5000; });
      await supabase.from('businesses').update({ knox_setup_outstanding: setupOutstanding }).eq('id', biz.id);
      if (!biz.knox_start_date) continue;
      const activePkg = biz.client_packages?.find(cp => cp.is_active);
      const plan = activePkg ? PLANS[activePkg.packages?.key] : null;

if (plan.type === 'perorder') {
  const start = new Date(biz.knox_start_date);
  const now = new Date();
  const subAmounts = biz.knox_sub_amounts || {};
  const subPayments = biz.knox_sub_payments || {};

  let d = new Date(start.getFullYear(), start.getMonth(), 1);
  while (d <= now) {
    const key = d.toISOString().slice(0, 7);
    const startDay = start.getDate();
    const monthStart = new Date(d.getFullYear(), d.getMonth(), startDay).toISOString();
    const monthEnd = new Date(d.getFullYear(), d.getMonth() + 1, startDay).toISOString();
    const { count } = await supabase
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .eq('business_id', biz.id)
      .eq('status', 'delivered')
      .gte('created_at', monthStart)
      .lt('created_at', monthEnd);

    subAmounts[key] = (count || 0) * 7;
    if (subPayments[key] === undefined) subPayments[key] = false;

    d = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  }

  let subOutstanding = 0;
  Object.keys(subPayments).forEach(k => {
    if (subPayments[k] === false) subOutstanding += subAmounts[k] || 0;
  });

  await supabase.from('businesses').update({
    knox_setup_outstanding: setupOutstanding,
    knox_sub_amounts: subAmounts,
    knox_sub_payments: subPayments,
    knox_outstanding: setupOutstanding + subOutstanding
  }).eq('id', biz.id);
  continue;
}

      const start = new Date(biz.knox_start_date);
      const now = new Date();
      const subAmounts = biz.knox_sub_amounts || {};
      const subPayments = biz.knox_sub_payments || {};

      // Fill sub_amounts for all past periods
let d = new Date(start.getFullYear(), start.getMonth(), 1);
let firstMonth = true;
while (d <= now) {
  const key = plan.type === 'yearly'
    ? String(d.getFullYear())
    : d.toISOString().slice(0, 7);

  if (firstMonth && plan.type === 'monthly') {
  subAmounts[key] = 0;
  subPayments[key] = true;
} else if (!subAmounts[key]) {
  subAmounts[key] = plan.amount;
}
if (subPayments[key] === undefined) subPayments[key] = false;

  firstMonth = false;
  d = plan.type === 'yearly'
    ? new Date(d.getFullYear() + 1, d.getMonth(), 1)
    : new Date(d.getFullYear(), d.getMonth() + 1, 1);
}
      // Calculate outstanding

let subOutstanding = 0;
Object.keys(subPayments).forEach(k => {
  if (subPayments[k] === false) subOutstanding += subAmounts[k] || 0;
});

await supabase.from('businesses').update({
  knox_setup_outstanding: setupOutstanding,
  knox_sub_amounts: subAmounts,
  knox_sub_payments: subPayments,
  knox_outstanding: setupOutstanding + subOutstanding
}).eq('id', biz.id);
    }
    console.log('✅ Billing sync done');
  } catch (e) {
    console.error('❌ Billing sync error:', e.message);
  }
}

// Run every hour
setInterval(syncAllBilling, 60 * 60 * 1000);
syncAllBilling();

// General Invoices
async function generateInvoices() {
  console.log('🧾 Invoice generation started:', new Date().toISOString());
  const today = new Date().toISOString().slice(0, 10);
  const isFirstOfMonth = today.slice(8, 10) === '01';

  const { data: packages, error } = await supabase
    .from('client_packages')
    .select('*, businesses(id, name), packages(id, key, name, price, billing_cycle)')
    .eq('is_active', true)
    .or(`next_due_date.lte.${today},packages.billing_cycle.eq.per_order`)

  if (error) { console.error('❌ Invoice gen error:', error.message); return; }
  if (!packages || packages.length === 0) { console.log('✅ No invoices due.'); return; }

  for (const cp of packages) {
    const business = cp.businesses;
    const pkg = cp.packages;
    if (!business || !pkg) continue;
    if (!cp.next_due_date && pkg.billing_cycle !== 'per_order') continue;

    // Skip if still in trial
    if (cp.trial && cp.trial_ends_at && new Date(cp.trial_ends_at) > new Date()) continue;

    // Skip if invoice already exists for this period
    const { data: existing } = await supabase
      .from('client_invoices')
      .select('id')
      .eq('business_id', business.id)
      .eq('period_start', pkg.billing_cycle === 'per_order' ? new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toISOString().split('T')[0] : cp.next_due_date)
      .limit(1);
    if (existing && existing.length > 0) continue;

    // Calculate amount
    let amount = pkg.price || 0;
    let monthStart, monthEnd;
    const billingCycle = pkg.billing_cycle || 'monthly';

    if (billingCycle === 'per_order') {
    if (!isFirstOfMonth) continue;
      const prevMonth = new Date(today);
      prevMonth.setMonth(prevMonth.getMonth() - 1);
      const monthStart = prevMonth.getFullYear() + '-' + String(prevMonth.getMonth() + 1).padStart(2, '0') + '-01';
      const monthEnd = new Date(prevMonth.getFullYear(), prevMonth.getMonth() + 1, 0).toISOString().split('T')[0];
      const { data: orders } = await supabase
        .from('orders')
        .select('id')
        .eq('business_id', business.id)
        .eq('status', 'delivered')
        .gte('created_at', monthStart)
        .lt('created_at', monthEnd);
      amount = (orders?.length || 0) * 7;
    }

    // Calculate next due date
    const currentDue = new Date(cp.next_due_date + 'T00:00:00');
    let nextDue;
    if (billingCycle === 'yearly') {
      nextDue = new Date(currentDue.setFullYear(currentDue.getFullYear() + 1));
    } else {
      nextDue = new Date(currentDue.setMonth(currentDue.getMonth() + 1));
    }
    const nextDueStr = nextDue.toISOString().slice(0, 10);

    if (billingCycle === 'per_order') {
  const { count: invCount } = await supabase.from('client_invoices').select('*', { count: 'exact', head: true }).eq('business_id', business.id).like('invoice_number', 'INV-%');
  const invoiceNumber = 'INV-' + business.id.slice(0, 6).toUpperCase() + '-' + ((invCount || 0) + 1);

  await supabase.from('client_invoices').insert({
    business_id: business.id,
    business_name: business.name,
    invoice_number: invoiceNumber,
    amount,
    billing_cycle: billingCycle,
    period_start: monthStart,
    period_end: monthEnd,
    due_date: cp.next_due_date,
    status: 'unpaid',
    notes: pkg.name
  });
}

    await supabase.from('client_packages').update({ next_due_date: nextDueStr }).eq('id', cp.id);

    console.log(`🧾 Invoice created: ${business.name} — ${pkg.name} — Rs. ${amount}`);
  }
  console.log('✅ Invoice generation done.');
}

// Run every day at midnight Sri Lanka time (18:30 UTC)
const cron = require('node-cron');
cron.schedule('30 18 * * *', async () => {
  await updateDueDateHistory();
  await generateInvoices();
  await backfillInvoices();
  await autoBlockOverdue();
});

async function updateDueDateHistory() {
  const { data: packages } = await supabase
    .from('client_packages')
    .select('id, start_date, trial, trial_ends_at, billing_cycle, package_id, due_date_history, next_due_date')
    .eq('is_active', true);

  for (const pkg of packages || []) {
    const firstDate = pkg.trial && pkg.trial_ends_at
  ? new Date(pkg.trial_ends_at).toISOString().split('T')[0]
  : pkg.start_date;

if (!firstDate) continue;

const history = [];
const today = new Date();

  if (pkg.billing_cycle === 'per_order') {
  // Due on 1st of every month after firstDate
  let current = new Date(firstDate);
  current = new Date(current.getFullYear(), current.getMonth() + 1, 1); // next 1st
  while (current <= today) {
    history.push(current.toISOString().split('T')[0]);
    current = new Date(current.getFullYear(), current.getMonth() + 1, 1);
  }
  } else {
  let current = new Date(firstDate);
  while (current <= today) {
    history.push(current.toISOString().split('T')[0]);
    if (pkg.billing_cycle === 'yearly') {
      current = new Date(current.setFullYear(current.getFullYear() + 1));
    } else {
      current = new Date(current.setMonth(current.getMonth() + 1));
    }
  }
  }

    await supabase
      .from('client_packages')
      .update({ due_date_history: history })
      .eq('id', pkg.id);
  }
  console.log('[billing] due_date_history updated for all clients');
}

async function backfillInvoices() {
  console.log('🔄 Backfill invoices started:', new Date().toISOString());
  try {
    const { data: pkgs } = await supabase
      .from('client_packages')
      .select('id, business_id, package_id, billing_cycle, business_name, next_due_date, due_date_history, package_history, trial_ends_at')
      .eq('is_active', true);

    let created = 0, skipped = 0;

    for (const pkg of pkgs || []) {
      const { data: pkgData } = await supabase
        .from('packages').select('price, billing_cycle, name').eq('id', pkg.package_id).single();
      if (!pkgData) { skipped++; continue; }

      const billingCycle = pkgData.billing_cycle || pkg.billing_cycle;
      const allDates = [...(pkg.due_date_history || [])].filter(Boolean);

      // Auto-create SUB- invoice for post-trial clients
      if (billingCycle !== 'per_order' && pkg.trial_ends_at) {
      const trialEnd = new Date(pkg.trial_ends_at).toISOString().split('T')[0];
      const today = new Date().toISOString().split('T')[0];
      if (trialEnd <= today) {
      const { data: existingSub } = await supabase.from('client_invoices').select('id')
      .eq('client_package_id', pkg.id).like('invoice_number', 'SUB-%').maybeSingle();
      if (!existingSub) {
      const subNum = 'SUB-' + pkg.business_id.substring(0,6).toUpperCase() + '-1';
      await supabase.from('client_invoices').insert({
        business_id: pkg.business_id, client_package_id: pkg.id,
        invoice_number: subNum, amount: pkgData.price,
        due_date: pkg.next_due_date, status: 'unpaid',
        billing_cycle: billingCycle, business_name: pkg.business_name,
        period_start: trialEnd, period_end: pkg.next_due_date,
        notes: pkgData.name,
      });
      created++;
      } else { skipped++; }
      }
       continue;
       }

      for (let i = 0; i < allDates.length; i++) {
        const date = allDates[i];

        if (billingCycle === 'per_order') {
          const { data: existing } = await supabase.from('client_invoices').select('id')
            .eq('business_id', pkg.business_id).eq('period_start', date).eq('billing_cycle', 'per_order').maybeSingle();
          if (existing) { skipped++; continue; }

          const monthEnd = new Date(new Date(date).getFullYear(), new Date(date).getMonth() + 1, 1).toISOString().split('T')[0];
          const { data: orders } = await supabase.from('orders').select('id')
            .eq('business_id', pkg.business_id).eq('status', 'delivered')
            .gte('created_at', date).lt('created_at', monthEnd);
          const amount = (orders?.length || 0) * 7;

          const { count: invCount } = await supabase.from('client_invoices').select('*', { count: 'exact', head: true })
            .eq('business_id', pkg.business_id).like('invoice_number', 'INV-%');
          const invNum = 'INV-' + pkg.business_id.substring(0,6).toUpperCase() + '-' + ((invCount || 0) + 1);

          await supabase.from('client_invoices').insert({
            business_id: pkg.business_id, client_package_id: pkg.id,
            invoice_number: invNum, amount, due_date: monthEnd, status: 'unpaid',
            billing_cycle: 'per_order', business_name: pkg.business_name,
            period_start: new Date(new Date(date).getFullYear(), new Date(date).getMonth() - 1, 1).toISOString().split('T')[0],
            period_end: new Date(new Date(date).getFullYear(), new Date(date).getMonth(), 0).toISOString().split('T')[0],
            notes: pkgData.name,
          });
          created++;
          } else {
          skipped++;
          continue;
          }
      }
    }
    console.log(`✅ Backfill done: ${created} created, ${skipped} skipped`);
  } catch(e) {
    console.error('❌ Backfill error:', e.message);
  }
}
async function autoBlockOverdue() {
  console.log('🔒 Auto-block check started:', new Date().toISOString());
  try {
    const today = new Date();
    const cutoff = new Date(today);
    cutoff.setDate(cutoff.getDate() - 7);
    const cutoffStr = cutoff.toISOString().split('T')[0];

    // Find businesses with unpaid invoices where due_date is older than 7 days
    const { data: invoices, error } = await supabase
      .from('client_invoices')
      .select('business_id')
      .eq('status', 'unpaid')
      .lt('due_date', cutoffStr);

    if (error) throw error;
    if (!invoices || invoices.length === 0) {
      console.log('✅ No businesses to block.');
      return;
    }

    // Get unique business IDs
    const bizIds = [...new Set(invoices.map(inv => inv.business_id))];

    for (const bizId of bizIds) {
     const { data: biz } = await supabase
  .from('businesses')
  .select('name, is_blocked')
  .eq('id', bizId)
  .single();
if (biz && !biz.is_blocked) {
  await supabase.from('businesses').update({ is_blocked: true }).eq('id', bizId);
  const { data: ownerUser } = await supabase
    .from('users')
    .select('email')
    .eq('business_id', bizId)
    .limit(1)
    .single();
  if (ownerUser && ownerUser.email) await sendAccountBlockedEmail(ownerUser.email, biz.name);
        console.log(`🔒 Blocked & emailed: ${biz.name} (${ownerUser.email})`);
      }
    }

    console.log(`✅ Auto-block done: ${bizIds.length} business(es) blocked.`);
  } catch (e) {
    console.error('❌ Auto-block error:', e.message);
  }
}

module.exports = { syncAllBilling, generateInvoices, updateDueDateHistory, backfillInvoices, autoBlockOverdue };