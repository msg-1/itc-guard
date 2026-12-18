import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import { APP_NAME } from './ui.jsx';
import Landing from './pages/Landing.jsx';
import { Login, Signup, ForgotPassword, ResetPassword, VerifyEmail } from './pages/Auth.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Client from './pages/Client.jsx';
import Run from './pages/Run.jsx';
import Billing from './pages/Billing.jsx';
import Settings from './pages/Settings.jsx';
import Admin from './pages/Admin.jsx';

function Protected({ children, role }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (role && user.role !== role) return <Navigate to="/dashboard" replace />;
  return children;
}

function GuestOnly({ children }) {
  const { user } = useAuth();
  return user ? <Navigate to="/dashboard" replace /> : children;
}

function Nav() {
  const { user, signOut } = useAuth();
  return (
    <header className="nav">
      <Link to="/" className="brand">{APP_NAME}</Link>
      <nav aria-label="Main">
        {user ? (
          <>
            <NavLink to="/dashboard">Clients</NavLink>
            <NavLink to="/billing">Billing</NavLink>
            <NavLink to="/settings">Settings</NavLink>
            {user.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
            <button type="button" className="link" onClick={() => signOut()}>Log out</button>
          </>
        ) : (
          <>
            <NavLink to="/login">Log in</NavLink>
            <Link to="/signup" className="btn">Get started</Link>
          </>
        )}
      </nav>
    </header>
  );
}

export default function App() {
  const { ready } = useAuth();
  if (!ready) return <div className="center" role="status">Loading…</div>;
  return (
    <>
      <Nav />
      <main className="container">
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
          <Route path="/signup" element={<GuestOnly><Signup /></GuestOnly>} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/dashboard" element={<Protected><Dashboard /></Protected>} />
          <Route path="/clients/:clientId" element={<Protected><Client /></Protected>} />
          <Route path="/runs/:runId" element={<Protected><Run /></Protected>} />
          <Route path="/billing" element={<Protected><Billing /></Protected>} />
          <Route path="/settings" element={<Protected><Settings /></Protected>} />
          <Route path="/admin" element={<Protected role="admin"><Admin /></Protected>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}
