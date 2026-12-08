'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import {
  auth,
  signInWithGoogle,
  logoutFirebase,
  isConfiguredFirebase,
} from '../lib/firebase';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { api, ApiError, UserProfileResponse } from '../lib/api';

export interface AppUser {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: 'teacher' | 'student';
}

interface AuthContextType {
  user: AppUser | null;
  loading: boolean;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  isFirebaseLive: boolean;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  loginWithGoogle: async () => { },
  logout: async () => { },
  isFirebaseLive: false,
});

function buildFallbackProfile(fbUser: FirebaseUser): AppUser {
  return {
    uid: fbUser.uid,
    email: fbUser.email || '',
    displayName: fbUser.displayName || fbUser.email?.split('@')[0] || 'Practitioner',
    photoURL: fbUser.photoURL || '',
    role: 'student', // Default is student unless registered as teacher in database
  };
}

function mapProfileResponse(profile: Partial<UserProfileResponse>, fallback: AppUser): AppUser {
  return {
    uid: profile.uid || fallback.uid,
    email: profile.email || fallback.email,
    displayName: profile.displayName || fallback.displayName,
    photoURL: profile.photoURL || fallback.photoURL,
    role: profile.role === 'teacher' ? 'teacher' : 'student',
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isFirebaseLive, setIsFirebaseLive] = useState<boolean>(false);
  const inFlightSyncRef = useRef<Map<string, Promise<AppUser>>>(new Map());

  const syncUserProfile = useCallback((fbUser: FirebaseUser): Promise<AppUser> => {
    const existingSync = inFlightSyncRef.current.get(fbUser.uid);
    if (existingSync) {
      return existingSync;
    }

    const syncPromise = (async (): Promise<AppUser> => {
      const fallback = buildFallbackProfile(fbUser);

      try {
        const token = await fbUser.getIdToken();
        let profile: Partial<UserProfileResponse> | null = null;

        try {
          profile = await api.getMe(token, fbUser.uid);
        } catch (err) {
          if (err instanceof ApiError && err.status === 404 && fallback.email) {
            profile = await api.createStudent(fallback.email, fallback.displayName);
          } else {
            throw err;
          }
        }

        if (!profile?.uid && fallback.email) {
          profile = await api.createStudent(fallback.email, fallback.displayName);
        }

        if (profile) {
          return mapProfileResponse(profile, fallback);
        }
      } catch (err) {
        console.warn('Failed to sync user profile with backend:', err);
      }

      return fallback;
    })().finally(() => {
      inFlightSyncRef.current.delete(fbUser.uid);
    });

    inFlightSyncRef.current.set(fbUser.uid, syncPromise);
    return syncPromise;
  }, []);

  useEffect(() => {
    setIsFirebaseLive(!!isConfiguredFirebase());

    if (isConfiguredFirebase()) {
      let isMounted = true;
      const unsubscribe = onAuthStateChanged(auth, async (fbUser: FirebaseUser | null) => {
        if (fbUser) {
          const currentProfile = await syncUserProfile(fbUser);
          if (!isMounted) return;
          setUser(currentProfile);
        } else {
          if (!isMounted) return;
          setUser(null);
        }
        if (isMounted) {
          setLoading(false);
        }
      });
      return () => {
        isMounted = false;
        unsubscribe();
      };
    } else {
      setLoading(false);
    }
  }, [syncUserProfile]);

  const loginWithGoogleHandler = async () => {
    try {
      const cred = await signInWithGoogle();
      const currentProfile = await syncUserProfile(cred.user);
      setUser(currentProfile);
    } catch (err: any) {
      console.error('Google Sign-In failed:', err);
      throw err;
    }
  };

  const logoutHandler = async () => {
    if (isConfiguredFirebase()) {
      await logoutFirebase();
    }
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        loginWithGoogle: loginWithGoogleHandler,
        logout: logoutHandler,
        isFirebaseLive,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

