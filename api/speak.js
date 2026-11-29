// POST /api/speak  {text, lang} -> the reply read aloud by ElevenLabs, as MP3.
// The key stays on the server. Without it replies are shown as text only.
const VOICE = 'JBFqnCBsd6RMkjVDRZzb'; // the voice used in ElevenLabs' API examples
const MODEL = 'eleven_v4_turbo'; // low latency, with Hindi and Marathi

module.exports = async function speak(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { text, lang } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 1500) return res.status(400).json({ error: 'text must be 1-1500 characters' });
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return res.status(503).json({ error: 'ELEVENLABS_API_KEY is not set' });

  const voice = encodeURIComponent(process.env.ELEVENLABS_VOICE_ID || VOICE);
  try {
    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'xi-api-key': key },
      // Hinglish is read as Hindi.
      body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || MODEL, language_code: ['en', 'mr'].includes(lang) ? lang : 'hi' }),
      signal: AbortSignal.timeout(11000),
    });
    if (!response.ok) throw new Error(`ElevenLabs ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const audio = Buffer.from(await response.arrayBuffer());
    res.setHeader('content-type', 'audio/mpeg');
    return res.status(200).end(audio);
  } catch (error) {
    console.error('speak failed', error.message);
    return res.status(502).json({ error: 'could not make speech' });
  }
};
