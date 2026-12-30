import { describe, expect, it } from "vitest";
import { createPublicKey, createVerify, hkdfSync, createDecipheriv, createECDH, randomBytes } from "node:crypto";
import { encryptPayload, vapidHeader, vapidPublicKey, b64u, unb64u } from "../src/push";

// Intent: Web Push (VAPID) from the Worker must be readable by a real browser's push stack.
// The receiver below is written with node:crypto, independent of the WebCrypto sender under test.
function receiver() {
  const ecdh = createECDH("prime256v1");
  const pub = ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    sub: { endpoint: "https://push.example.net/send/abc", p256dh: b64u(pub), auth: b64u(auth) },
    decrypt(msg: Uint8Array): string {
      const m = Buffer.from(msg);
      const salt = m.subarray(0, 16);
      const idlen = m[20];
      const asPub = m.subarray(21, 21 + idlen);
      const ct = m.subarray(21 + idlen);
      const secret = ecdh.computeSecret(asPub);
      const ikm = Buffer.from(hkdfSync("sha256", secret, auth, Buffer.concat([Buffer.from("WebPush: info\0"), pub, asPub]), 32));
      const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
      const d = createDecipheriv("aes-128-gcm", cek, nonce);
      d.setAuthTag(ct.subarray(ct.length - 16));
      const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      expect(plain[plain.length - 1]).toBe(2);
      return plain.subarray(0, plain.length - 1).toString();
    },
  };
}

describe("web push", () => {
  it("encrypts a payload the subscriber can decrypt", async () => {
    const r = receiver();
    const text = JSON.stringify({ title: "back tonight", body: "3 to look at, 1 back from later" });
    const out = await encryptPayload(r.sub, new TextEncoder().encode(text));
    expect(r.decrypt(out)).toBe(text);
  });

  it("signs a VAPID token the push service can verify with the published key", async () => {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", kp.privateKey));
    const h = await vapidHeader(jwk, "https://fcm.googleapis.com/fcm/send/xyz", "mailto:me@example.com", 1_800_000_000_000);
    const [, jwt, k] = /^vapid t=(\S+), k=(\S+)$/.exec(h)!;
    expect(k).toBe(vapidPublicKey(jwk));
    const [head, claims, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(unb64u(claims)).toString())).toEqual({
      aud: "https://fcm.googleapis.com", exp: 1_800_000_000 + 43200, sub: "mailto:me@example.com",
    });
    // The push service only has k from the header, so verify with that raw uncompressed point.
    const raw = Buffer.from(unb64u(k));
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) }, format: "jwk" });
    const ok = createVerify("SHA256").update(`${head}.${claims}`).verify({ key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(unb64u(sig)));
    expect(ok).toBe(true);
  });
});
