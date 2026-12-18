import { createContext, useContext, useEffect, useState } from 'react';
import { api, refreshSession, setAccessToken } from './api.js';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    refreshSession().then(setUser).finally(() => setReady(true));
  }, []);

  const value = {
    user,
    ready,
    setUser,
    signIn(data) { setAccessToken(data.accessToken); setUser(data.user); },
    async signOut(everywhere = false) {
      await api(everywhere ? '/auth/logout-all' : '/auth/logout', { method: 'POST' }).catch(() => {});
      setAccessToken(null);
      setUser(null);
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
