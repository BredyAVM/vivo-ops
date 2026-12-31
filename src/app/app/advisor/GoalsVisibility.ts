'use client';

import { createContext } from 'react';

// Mirror the existing navigation decision. The destination still enforces access.
export const GoalsVisibility = createContext(false);
