// Page de suivi : jamais indexée par Google, et l'adresse secrète n'est transmise à aucun autre site (lien « avis Google », etc.)
export const metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function SuiviLayout({ children }) {
  return children;
}
