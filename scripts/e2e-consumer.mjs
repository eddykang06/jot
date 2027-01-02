// Stands in for northstar in the end-to-end run. It is the public Worker of the run: /rpc/<call> reaches jot's Inbox
// through a service binding, and every other path goes to jot's own front door, as the internet would reach it.
export default {
  async fetch(req, env) {
    const call = /^\/rpc\/(list|done|later|image)$/.exec(new URL(req.url).pathname)?.[1];
    if (!call) return env.JOT_HTTP.fetch(req);
    try {
      const result = await env.JOT[call](...(await req.json()));
      return call === "image" && result ? new Response(result.stream, { headers: { "Content-Type": result.mime } }) : Response.json(result);
    } catch (e) {
      return Response.json({ error: String(e.message ?? e) }, { status: 500 });
    }
  },
};
