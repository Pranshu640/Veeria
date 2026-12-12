import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { db, newId } from './db.js';

const scryptAsync = promisify(scrypt);

/** @param {string} password */
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = /** @type {Buffer} */ (await scryptAsync(password, salt, 64));
  return `${salt}:${key.toString('hex')}`;
}

/** @param {string} password @param {string} stored */
export async function checkPassword(password, stored) {
  const [salt, hex] = stored.split(':');
  const key = /** @type {Buffer} */ (await scryptAsync(password, salt, 64));
  return timingSafeEqual(key, Buffer.from(hex, 'hex'));
}

/** @param {string} email @param {string} name @param {string} password */
export async function createUser(email, name, password) {
  const user = { id: newId(), email: email.toLowerCase(), name, passwordHash: await hashPassword(password), createdAt: new Date() };
  db.users.set(user.id, user);
  return user;
}

/** @param {string} email */
export function findUserByEmail(email) {
  for (const u of db.users.values()) if (u.email === email.toLowerCase()) return u;
  return null;
}
