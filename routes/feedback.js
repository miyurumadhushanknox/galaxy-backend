const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { sendFeedbackEmail } = require('../email');

router.post('/', authMiddleware, async (req, res) => {
  try {
    const { type, message, bizName, userName } = req.body;
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }
    const safeType = ['Complaint', 'Recommendation', 'Question'].includes(type) ? type : 'Question';
    await sendFeedbackEmail(
      safeType,
      String(message).trim().slice(0, 2000),
      bizName || 'Unknown business',
      userName || req.user.username || 'Unknown user'
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Feedback error:', err);
    res.status(500).json({ error: 'Could not send feedback' });
  }
});

module.exports = router;
