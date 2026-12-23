import type { Metadata } from 'next';
import { Finance } from './Finance';

export const metadata: Metadata = { title: '财务分析' };

export default function FinancePage() {
  return <Finance />;
}
