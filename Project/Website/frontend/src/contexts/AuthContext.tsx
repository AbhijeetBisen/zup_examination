import React, { createContext, useContext, useState, useEffect } from 'react';
import { 
  onAuthStateChanged,
  signOut as firebaseSignOut,
  type User as FirebaseUser
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import { apiRequest } from '../services/apiService';

export type Role = 'student' | 'admin' | 'invigilator' | null;

interface AuthContextType {
  role: Role;
  user: FirebaseUser | null;
  loading: boolean;
  logout: () => Promise<void>;
  syncBackendSession: (email: string, name?: string, requestedRole?: string) => Promise<Role>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [role, setRole] = useState<Role>(null);
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [loading, setLoading] = useState(true);

  // Sync token and role strictly with the backend
  const syncBackendSession = async (email: string, name?: string, requestedRole = 'student'): Promise<Role> => {
    try {
      const data = await apiRequest('/api/auth/token', {
        method: 'POST',
        body: JSON.stringify({
          email,
          name: name || email.split('@')[0],
          role: requestedRole
        })
      });

      if (data && data.token && data.user) {
        localStorage.setItem('auth_token', data.token);
        localStorage.setItem('auth_email', data.user.email);
        localStorage.setItem('auth_name', data.user.name);
        setRole(data.user.role as Role);
        return data.user.role as Role;
      }
    } catch (e) {
      console.warn('Backend authentication sync notice:', e);
    }
    return null;
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser && currentUser.email) {
        try {
          // Fetch trusted role from Firestore users/{uid}
          const docRef = doc(db, 'users', currentUser.uid);
          const docSnap = await getDoc(docRef);
          
          let trustedRole: Role = null;
          if (docSnap.exists()) {
            trustedRole = docSnap.data().role as Role;
          }

          // Authorize with backend server to receive verified session JWT
          const backendRole = await syncBackendSession(
            currentUser.email,
            currentUser.displayName || currentUser.email.split('@')[0],
            trustedRole || 'student'
          );

          setRole(backendRole || trustedRole || 'student');
        } catch (e) {
          console.error("Failed to read user authentication profile:", e);
          const backendRole = await syncBackendSession(currentUser.email);
          setRole(backendRole || 'student');
        }
      } else {
        setRole(null);
        localStorage.removeItem('auth_token');
        localStorage.removeItem('auth_email');
        localStorage.removeItem('auth_name');
      }
      setLoading(false);
    });

    return unsubscribe;
  }, []);

  const logout = async () => {
    setRole(null);
    localStorage.removeItem('auth_token');
    localStorage.removeItem('auth_email');
    localStorage.removeItem('auth_name');
    try {
      await firebaseSignOut(auth);
    } catch (e) {
      console.log("Firebase signout notice:", e);
    }
  };

  return (
    <AuthContext.Provider value={{ role, user, loading, logout, syncBackendSession }}>
      {!loading && children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
