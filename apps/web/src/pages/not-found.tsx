import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { Button, Card } from '../components/ui';

export function NotFoundPage() {
  return (
    <div className="grid min-h-[60vh] place-items-center">
      <Card className="p-12 text-center">
        <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-primary-soft text-primary"><Compass className="h-6 w-6" /></div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">404</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-[-0.03em]">That page does not exist</h1>
        <p className="mt-2 text-sm text-muted">It may have moved, or your role may not have access to it.</p>
        <Link to="/dashboard" className="mt-5 inline-block"><Button>Back to dashboard</Button></Link>
      </Card>
    </div>
  );
}
