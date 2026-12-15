import type { Metadata } from 'next';
import { Operations } from './Operations';

export const metadata: Metadata = { title: '运营计划' };

export default function OperationsPage() {
  return <Operations />;
}
