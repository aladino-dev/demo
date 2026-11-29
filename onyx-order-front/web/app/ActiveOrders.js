'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiGet } from '../lib/api';
import Icon from '../lib/Icon';
import { forgetOrder, isFinished, savedOrders, subscribeToSavedOrders } from '../lib/order-tracking';

const STATUS = {
  new: ['Reçue', 'receipt', 1],
  preparing: ['En cuisine', 'chef', 2],
  ready: ['Prête', 'bag', 3],
  delivering: ['En route', 'scooter', 4],
};

export default function ActiveOrders() {
  const [orders, setOrders] = useState([]);

  useEffect(() => {
    let stopped = false;
    let checking = false;
    let refreshPending = false;
    const refresh = async () => {
      if (checking) { refreshPending = true; return; }
      checking = true;
      try {
        const detailsByToken = new Map();
        await Promise.all(savedOrders().map(async ({ token }) => {
          try {
            const order = await apiGet(`/orders/${encodeURIComponent(token)}`);
            if (!stopped && isFinished(order.status)) forgetOrder(token);
            else detailsByToken.set(token, { status: order.status, mode: order.mode });
          } catch (error) {
            if (!stopped && error.status === 404) forgetOrder(token);
          }
        }));
        if (!stopped) setOrders(savedOrders().map((order) => ({ ...order, ...detailsByToken.get(order.token) })));
      } finally {
        checking = false;
        if (!stopped && refreshPending) { refreshPending = false; refresh(); }
      }
    };
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    const interval = setInterval(refreshWhenVisible, 20000);
    const unsubscribe = subscribeToSavedOrders(refresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      stopped = true;
      clearInterval(interval);
      unsubscribe();
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, []);

  if (!orders.length) return null;
  return (
    <aside className="wrap active-orders" aria-label="Commandes en cours">
      {orders.map(({ token, number, status, mode }) => {
        const [label, icon, step] = STATUS[status] || ['Suivi disponible', 'receipt', 0];
        return (
        <Link key={token} href={`/suivi/${encodeURIComponent(token)}`} className="active-order-link">
          <span className="active-order-icon"><Icon name={icon} size={25} /></span>
          <span className="active-order-info">
            {number != null && <small>Commande n° {number}</small>}
            <strong>{label}</strong>
            {step > 0 && <span className="active-order-progress" aria-hidden="true">
              {Array.from({ length: mode === 'delivery' ? 5 : 4 }, (_, index) => <i key={index} className={index < step ? 'filled' : ''} />)}
            </span>}
          </span>
          <span className="active-order-action">Voir le suivi</span>
        </Link>
        );
      })}
    </aside>
  );
}
