// Prints a VAPID key pair as a JWK. Store it as the VAPID_JWK secret: wrangler secret put VAPID_JWK
import { webcrypto as c } from "node:crypto";
const { privateKey } = await c.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
console.log(JSON.stringify(await c.subtle.exportKey("jwk", privateKey)));
