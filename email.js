const { Resend } = require('resend');


const resend = new Resend(process.env.RESEND_API_KEY);

const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

async function sendPasswordResetEmail(toEmail, resetToken) {
  const resetLink = `${process.env.FRONTEND_URL}/reset-password?token=${resetToken}`;
  
  await resend.emails.send({
    from: 'Galaxy <onboarding@resend.dev>',
    to: toEmail,
    subject: 'Reset Your Galaxy Password',
    html: `
      <h2>Password Reset Request</h2>
      <p>Click the link below to reset your password:</p>
      <a href="${resetLink}" style="background:#4F46E5;color:white;padding:12px 24px;text-decoration:none;border-radius:6px;">Reset Password</a>
      <p>This link expires in 1 hour.</p>
      <p>If you did not request this, ignore this email.</p>
    `
  });
}

async function sendAccountBlockedEmail(toEmail, bizName) {
  await transporter.sendMail({
    from: `"Galaxy" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Your Galaxy Account Has Been Suspended',
    html: `
      <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#f9f9f9;border-radius:12px">
        <h2 style="color:#18182b;margin-bottom:8px">Account Suspended</h2>
        <p style="color:#555;font-size:14px">Hi <strong>${bizName}</strong>,</p>
        <p style="color:#555;font-size:14px">Your Galaxy account has been temporarily suspended due to an outstanding unpaid invoice.</p>
        <p style="color:#555;font-size:14px">Please clear your payment to regain access.</p>
        <p style="color:#555;font-size:14px;margin-top:24px">📞 Contact us: <strong>075 273 1474</strong></p>
        <p style="color:#aaa;font-size:12px;margin-top:32px">Galaxy by KNOX</p>
      </div>
    `,
  });
}

async function sendWelcomeEmail(toEmail, bizName, username, password, plan, startDate) {
  const logoPath = path.join(__dirname, 'logo.png');
  const hasLogo = fs.existsSync(logoPath);

  await transporter.sendMail({
    from: `"Galaxy" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: `Welcome to Galaxy – ${bizName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px;border:1px solid #e4e4f0;border-radius:8px;background:#ffffff">
        ${hasLogo ? `<img src="cid:galaxylogo" style="height:48px;margin-bottom:16px;display:block" alt="Galaxy" />` : `<h3 style="color:#18182b;margin:0 0 16px">Galaxy</h3>`}
        <h2 style="color:#18182b;margin:0 0 4px">Welcome to Galaxy!</h2>
        <p style="color:#555;font-size:14px;margin:0 0 20px">Hi <strong>${bizName}</strong>, your account has been successfully created.</p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0">
          <tr><td style="padding:8px 0;color:#9090b8;font-size:12px;text-transform:uppercase;letter-spacing:0.5px" colspan="2">Login Credentials</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#9090b8">Portal URL</td><td style="padding:8px 0;font-weight:600;font-size:14px;color:#18182b"><a href="https://galaxylive.lk" style="color:#e05a2b;text-decoration:none">galaxylive.lk</a></td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#9090b8">Username</td><td style="padding:8px 0;font-weight:600;font-size:14px;color:#18182b">${username}</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#9090b8">Password</td><td style="padding:8px 0;font-weight:600;font-size:14px;color:#18182b">${password}</td></tr>
        </table>
        <table style="width:100%;border-collapse:collapse;margin:16px 0">
          <tr><td style="padding:8px 0;color:#9090b8;font-size:12px;text-transform:uppercase;letter-spacing:0.5px" colspan="2">Package Details</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#9090b8">Plan</td><td style="padding:8px 0;font-weight:600;font-size:14px;color:#18182b">${plan}</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#9090b8">Start Date</td><td style="padding:8px 0;font-weight:600;font-size:14px;color:#18182b">${startDate}</td></tr>
        </table>
        <p style="color:#9090b8;font-size:12px;margin-top:24px">Please change your password after your first login.</p>
        <p style="color:#9090b8;font-size:12px;margin-top:32px">KNOX · Galaxy Stock Management System</p>
      </div>
    `,
    attachments: hasLogo ? [{
      filename: 'logo.png',
      path: logoPath,
      cid: 'galaxylogo',
    }] : [],
  });
}

async function sendFeedbackEmail(type, message, bizName, userName) {
  const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  await transporter.sendMail({
    from: `"Galaxy" <${process.env.EMAIL_USER}>`,
    to: 'miurumadushan26@gmail.com',
    subject: `Galaxy Feedback (${type}) - ${bizName}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px;border:1px solid #e4e4f0;border-radius:12px">
        <h2 style="color:#18182b;margin:0 0 12px">New ${esc(type)}</h2>
        <p style="color:#555;font-size:14px;margin:0 0 4px"><strong>Business:</strong> ${esc(bizName)}</p>
        <p style="color:#555;font-size:14px;margin:0 0 16px"><strong>User:</strong> ${esc(userName)}</p>
        <div style="background:#f8f8fc;padding:14px;border-radius:10px;font-size:14px;color:#18182b;white-space:pre-wrap">${esc(message)}</div>
      </div>
    `,
  });
}

module.exports = { sendPasswordResetEmail, sendAccountBlockedEmail, sendWelcomeEmail, sendFeedbackEmail };
