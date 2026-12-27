// Checks that a release was signed by its developer. Knows nothing about Foundry, so any repository can use it.
// TODO(shared): release-signing, proposed to mbround18-shared as a crate and a package.
import { createHash, createPublicKey, verify } from "node:crypto";

/** What gets signed: one list for the whole release. Naming the repository and version keeps signatures from being swapped. */
export type Release = { repo: string; version: string; date: string; files: Record<string, string> };

export const LIST = "release.json";
export const SIGNATURE = `${LIST}.sig`;
/** ssh-keygen's `-n`: a signature made for anything else, such as a git commit, does not count. */
export const NAMESPACE = "release@mbround18";
/** Public halves. The spare is kept offline; to replace a key, ship the new one in a release signed with an old one. */
export const KEYS = [
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKNJrN7YRDFthJm9qc/1C6vXBsrTn/ihhn9DCrkf7/lQ mbround18 release",
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXH9fJ4n5vaWeri19zecG0MvdVJmdcLOF98qkoXoJg/ mbround18 release spare",
];

export const sha256 = (data: Uint8Array) => `sha256:${createHash("sha256").update(data).digest("hex")}`;

const field = (data: Uint8Array | string) => {
  const bytes = Buffer.from(data as string);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

/** Takes SSH's length-prefixed fields off the front of `data`. */
function fields(data: Buffer, count: number): Buffer[] {
  const found: Buffer[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const end = at + 4 + data.readUInt32BE(at);
    if (end > data.length) throw new Error("cut short");
    found.push(data.subarray(at + 4, end));
    at = end;
  }
  if (at !== data.length) throw new Error("too long");
  return found;
}

/** Whether `armored`, from `ssh-keygen -Y sign`, is a signature of `data` by one of `keys` (Ed25519 only). */
export function isSigned(data: Uint8Array, armored: string, keys: string[], namespace: string): boolean {
  try {
    const body = /^-----BEGIN SSH SIGNATURE-----([A-Za-z0-9+/=\s]+)-----END SSH SIGNATURE-----\s*$/.exec(armored)?.[1];
    const blob = Buffer.from(body ?? "", "base64");
    // The format: https://github.com/openssh/openssh-portable/blob/master/PROTOCOL.sshsig
    if (blob.toString("latin1", 0, 6) !== "SSHSIG" || blob.readUInt32BE(6) !== 1) return false;
    const [key, space, reserved, hash, signature] = fields(blob.subarray(10), 5) as [Buffer, Buffer, Buffer, Buffer, Buffer];
    if (!keys.some((known) => key.equals(Buffer.from(known.split(" ")[1]!, "base64")))) return false;
    if (space.toString() !== namespace || hash.toString() !== "sha512") return false;
    const [keyType, point] = fields(key, 2) as [Buffer, Buffer];
    const [type, bytes] = fields(signature, 2) as [Buffer, Buffer];
    if (keyType.toString() !== "ssh-ed25519" || type.toString() !== "ssh-ed25519") return false;
    const digest = createHash("sha512").update(data).digest();
    const signed = Buffer.concat([Buffer.from("SSHSIG"), field(space), field(reserved), field(hash), field(digest)]);
    const jwk = { kty: "OKP", crv: "Ed25519", x: point.toString("base64url") };
    return verify(null, signed, createPublicKey({ key: jwk, format: "jwk" }), bytes);
  } catch {
    return false; // Not a signature at all.
  }
}

/** Reads a release's list, once sure who wrote it and for what. */
export function openRelease(list: Uint8Array, signature: string, repo: string, keys = KEYS): Release {
  if (!isSigned(list, signature, keys, NAMESPACE)) throw new Error("its signature is not the developer's");
  const release = JSON.parse(Buffer.from(list).toString()) as Release;
  if (release.repo !== repo) throw new Error(`it was signed for ${release.repo}`);
  return release;
}
