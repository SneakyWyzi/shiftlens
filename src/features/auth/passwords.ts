import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const keyLength = 64;
export const PASSWORD_MAX = 256;
export const USERNAME_MAX = 48;

export function normalizeUsername(name: string) {
  return name.trim().toLowerCase();
}

export function validUsername(name: string) {
  return /^[a-z0-9][a-z0-9._-]{2,47}$/.test(name);
}

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashPassword(password: string) {
  if ([...password].length < 12 || password.length > PASSWORD_MAX || !password.trim()) {
    throw new Error("Пароль должен содержать от 12 до 256 символов.");
  }
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt-v1:${salt.toString("hex")}:${key.toString("hex")}`;
}

const dummyHash = `scrypt-v1:${randomBytes(16).toString("hex")}:${randomBytes(keyLength).toString("hex")}`;

export async function verifyPassword(password: string, hash: string | undefined) {
  const parsed = /^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{128})$/.exec(hash ?? "");
  if (password.length > PASSWORD_MAX) return false;
  const work = parsed ?? dummyHash.split(":");
  const key = await derive(password, Buffer.from(work[1], "hex"));
  const matches = timingSafeEqual(key, Buffer.from(work[2], "hex"));
  return parsed !== null && matches;
}
