import { SLUG } from './api';

const key = `onyx-active-orders:${SLUG}`;
const validToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]+$/.test(token);

export function savedOrders() {
  try {
    const orders = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(orders) ? orders.filter((order) => validToken(order?.token)) : [];
  } catch {
    return [];
  }
}

export function isFinished(status) {
  return status === 'done' || status === 'cancelled';
}

export function rememberOrder(token, number) {
  if (!validToken(token)) return;
  const orders = savedOrders();
  if (orders.some((order) => order.token === token && order.number === number)) return;
  try {
    localStorage.setItem(key, JSON.stringify([{ token, number }, ...orders.filter((order) => order.token !== token)]));
  } catch {}
}

export function forgetOrder(token) {
  const orders = savedOrders();
  if (!orders.some((order) => order.token === token)) return;
  try {
    localStorage.setItem(key, JSON.stringify(orders.filter((order) => order.token !== token)));
  } catch {}
}

export function subscribeToSavedOrders(callback) {
  const onStorage = (event) => { if (event.key === key || event.key === null) callback(); };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
