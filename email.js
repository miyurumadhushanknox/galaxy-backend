const { Resend } = require('resend');

const resend = new Resend(process.env.RESEND_API_KEY);

const nodemailer = require('nodemailer');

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
  await transporter.sendMail({
    from: `"Galaxy" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Welcome to Galaxy! 🎉',
    html: `
      <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#f9f9f9;border-radius:12px">
        <h2 style="color:#18182b;margin-bottom:4px">Welcome to Galaxy! 🎉</h2>
        <p style="color:#555;font-size:14px">Hi <strong>${bizName}</strong>, your account has been successfully created.</p>

        <div style="background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:16px 20px;margin:20px 0">
          <p style="margin:0 0 4px;font-size:12px;color:#999;text-transform:uppercase;letter-spacing:0.5px">Login Credentials</p>
          <p style="margin:8px 0;font-size:14px;color:#333">🌐 <strong>URL:</strong> <a href="https://galaxylive.lk" style="color:#e05a2b">galaxylive.lk</a></p>
          <p style="margin:8px 0;font-size:14px;color:#333">👤 <strong>Username:</strong> ${username}</p>
          <p style="margin:8px 0;font-size:14px;color:#333">🔑 <strong>Password:</strong> ${password}</p>
        </div>

        <div style="background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:16px 20px;margin:20px 0">
          <p style="margin:0 0 4px;font-size:12px;color:#999;text-transform:uppercase;letter-spacing:0.5px">Package Details</p>
          <p style="margin:8px 0;font-size:14px;color:#333">📦 <strong>Plan:</strong> ${plan}</p>
          <p style="margin:8px 0;font-size:14px;color:#333">📅 <strong>Start Date:</strong> ${startDate}</p>
        </div>

        <p style="color:#888;font-size:13px">Please change your password after your first login.</p>
        <p style="color:#555;font-size:14px;margin-top:24px">📞 Contact us: <strong>075 273 1474</strong></p>
        <p style="color:#aaa;font-size:12px;margin-top:32px">Galaxy by KNOX</p>
      </div>
    `,
  });
}

module.exports = { sendPasswordResetEmail, sendAccountBlockedEmail, sendWelcomeEmail };
