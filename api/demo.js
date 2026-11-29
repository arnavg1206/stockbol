// GET /api/demo -> {number} where WhatsApp opens for sample suppliers, which have no number of their own.
module.exports = async function demo(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  return res.status(200).json({ number: String(process.env.DEMO_SUPPLIER_NUMBER || '').replace(/\D/g, '') });
};
