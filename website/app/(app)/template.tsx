'use client';

import { motion } from 'framer-motion';
import type { ReactNode } from 'react';

// Every app screen fades and lifts in when you open it.
export default function PageTransition({ children }: { children: ReactNode }) {
  return (
    <motion.div className="page" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}>
      {children}
    </motion.div>
  );
}
