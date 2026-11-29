// One structured-output request to Claude. Shared by the API routes (the underscore keeps it off the web).
class ModelError extends Error {}

async function askClaude({ system, content, schema, maxTokens = 1000, timeout = 5500 }) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
      max_tokens: maxTokens,
      thinking: { type: 'disabled' }, // speed matters more than deliberation here
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      system,
      messages: [{ role: 'user', content }],
    }),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json();
  if (!response.ok) throw new ModelError(`Anthropic ${response.status}: ${data.error && data.error.message}`);
  if (data.stop_reason !== 'end_turn') throw new ModelError(`stopped: ${data.stop_reason}`);
  return JSON.parse(data.content.find((b) => b.type === 'text').text);
}

const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

module.exports = { askClaude, nullable, object };
