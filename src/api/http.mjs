// The HTTP pieces every Local API route module shares: the error the server turns into a JSON error body, and the
// JSON body reader. Kept apart from api.mjs so src/<feature>/routes.mjs can use them without importing the server.

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function readJson(req, limit = 65536) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'too_large', `Body exceeds ${Math.round(limit / 1024)} KB`);
    chunks.push(c);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw 0;
    return body;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Body must be a JSON object');
  }
}
