import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, EyeOff, Fingerprint, KeyRound, Layers3, Loader2, LockKeyhole, ServerCog, ShieldCheck, Sparkles } from 'lucide-react';
import { useAuth, TwoFactorRequired } from '../lib/auth';
import { apiErrorDetails, apiErrorMessage } from '../lib/api';
import { BrandMark } from '../components/brand';
import { Button, Field, Input } from '../components/ui';
import { cn } from '../lib/utils';

export function LoginPage() {
  const { session, login, verifyTwoFactor, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const [challenge, setChallenge] = useState<string | null>(() => sessionStorage.getItem('bpa_challenge'));
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);

  useEffect(() => {
    if (session) navigate('/dashboard', { replace: true });
  }, [session, navigate]);

  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDetails([]);
    setSubmitting(true);
    try {
      await login(email.trim(), password, remember);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      if (err instanceof TwoFactorRequired) {
        setChallenge(err.challenge);
        setCode('');
      } else {
        setError(apiErrorMessage(err));
        setDetails(apiErrorDetails(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (!challenge) return;
    setError(null);
    setDetails([]);
    setSubmitting(true);
    try {
      await verifyTwoFactor(challenge, code);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background lg:grid lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden overflow-hidden border-r border-white/5 bg-[#070a10] text-white lg:flex lg:flex-col">
        <div className="absolute inset-0 mesh opacity-90" />
        <div className="absolute inset-0 login-grid opacity-30" />
        <div className="relative z-10 flex h-full flex-col p-10 xl:p-14">
          <div className="flex items-center gap-2.5">
            <BrandMark size={36} />
            <div>
              <p className="text-[17px] font-semibold tracking-[-0.03em]">BPanel</p>
              <p className="text-[10px] uppercase tracking-[0.16em] text-white/45">Hosting control plane</p>
            </div>
          </div>

          <div className="mt-auto max-w-xl">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] text-white/70">
              <Sparkles className="h-3 w-3 text-[#8fb4ff]" />
              One panel. Every node. Full control.
            </div>
            <h1 className="text-balance text-[42px] font-semibold leading-[1.05] tracking-[-0.04em] xl:text-[52px]">
              Hosting control,
              <br />
              <span className="bg-gradient-to-r from-[#9db9ff] via-[#8fd8ff] to-[#c0a8ff] bg-clip-text text-transparent">without the noise.</span>
            </h1>
            <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-white/55">
              Manage accounts, files, domains, mail, databases and security across your fleet — from one fast, auditable control plane.
            </p>

            <div className="mt-10 grid max-w-lg grid-cols-2 gap-3">
              {[
                { icon: ServerCog, title: 'Multi-node by design', text: 'Provision across servers with signed agents.' },
                { icon: ShieldCheck, title: 'Kernel-enforced limits', text: 'cgroups v2, quotas and per-account isolation.' },
                { icon: Layers3, title: 'Unified services', text: 'DNS, mail, web, databases and backups.' },
                { icon: Fingerprint, title: 'Audit everything', text: 'Hash-chained activity you can verify.' },
              ].map((f) => (
                <div key={f.title} className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-4 backdrop-blur-sm">
                  <f.icon className="mb-2.5 h-4 w-4 text-[#8fb4ff]" />
                  <p className="text-[13px] font-medium text-white/90">{f.title}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-white/40">{f.text}</p>
                </div>
              ))}
            </div>

            <div className="mt-10 flex items-center gap-6 text-[11px] text-white/40">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#5ee0a0]" /> Argon2id
              </span>
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#5ee0a0]" /> TOTP 2FA
              </span>
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#5ee0a0]" /> CSRF + RBAC
              </span>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between pt-10 text-[10px] text-white/30">
            <span>© {new Date().getFullYear()} BPanel</span>
            <span>Rust agents · Node.js control plane</span>
          </div>
        </div>
      </div>

      <div className="flex min-h-screen flex-col bg-background">
        <div className="flex items-center justify-between p-6 lg:p-8">
          <div className="flex items-center gap-2 lg:hidden">
            <BrandMark size={30} />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">BPanel</span>
          </div>
          <div className="ml-auto text-[11px] text-muted">
            Need help? <a className="font-medium text-primary hover:underline" href="mailto:support@bpanel.local">Contact support</a>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center px-6 pb-16 pt-4">
          <div className="w-full max-w-[400px] animate-fade-up">
            <div className="mb-8">
              <div className="mb-5 grid h-11 w-11 place-items-center rounded-2xl border border-border bg-surface shadow-sm">
                {challenge ? <LockKeyhole className="h-5 w-5 text-primary" /> : <KeyRound className="h-5 w-5 text-primary" />}
              </div>
              <h2 className="text-[28px] font-semibold tracking-[-0.035em]">{challenge ? 'Two-factor verification' : 'Welcome back'}</h2>
              <p className="mt-1.5 text-[13px] text-muted">
                {challenge ? 'Enter the 6-digit code from your authenticator app to continue.' : 'Sign in to your BPanel account to continue.'}
              </p>
            </div>

            {error && (
              <div className="mb-5 rounded-xl border border-danger/25 bg-danger-soft px-3.5 py-3 text-[13px] text-danger">
                <p>{error}</p>
                {details.length > 0 && (
                  <ul className="mt-1 list-inside list-disc text-[11px] opacity-80">
                    {details.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {challenge ? (
              <form onSubmit={handleVerify} className="space-y-4">
                <Field label={useRecovery ? 'Recovery code' : 'Verification code'}>
                  <Input
                    autoFocus
                    value={code}
                    onChange={(e) => setCode(useRecovery ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder={useRecovery ? 'XXXXX-XXXXX' : '000000'}
                    inputMode={useRecovery ? 'text' : 'numeric'}
                    autoComplete="one-time-code"
                    className={cn('h-12 text-center font-mono tracking-[0.4em]', useRecovery && 'text-sm tracking-[0.15em]')}
                  />
                </Field>
                <Button type="submit" size="lg" className="w-full" loading={submitting} disabled={code.length < 6}>
                  Verify and continue
                  <ArrowRight className="h-4 w-4" />
                </Button>
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setCode('');
                    setError(null);
                  }}
                  className="w-full text-center text-[12px] text-muted hover:text-foreground"
                >
                  {useRecovery ? 'Use an authenticator code instead' : 'Use a recovery code instead'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    sessionStorage.removeItem('bpa_challenge');
                    setChallenge(null);
                    setCode('');
                    setError(null);
                  }}
                  className="w-full text-center text-[12px] text-muted hover:text-foreground"
                >
                  Back to sign in
                </button>
              </form>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <Field label="Email address">
                  <Input
                    type="email"
                    autoComplete="username"
                    autoFocus
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    className="h-11"
                    required
                  />
                </Field>
                <Field label="Password">
                  <div className="relative">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="h-11 pr-11"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted hover:bg-surface-3 hover:text-foreground"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                <div className="flex items-center justify-between pt-1">
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-border bg-surface-2 accent-[var(--primary)]"
                    />
                    Keep me signed in
                  </label>
                  <span className="text-[12px] text-muted-soft">Contact your administrator to reset</span>
                </div>

                <Button type="submit" size="lg" className="mt-2 w-full" loading={submitting} disabled={!email || !password}>
                  Sign in
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </form>
            )}

            <div className="mt-8 flex items-center gap-2 rounded-xl border border-border bg-surface/60 px-3.5 py-3 text-[11px] leading-relaxed text-muted">
              <ShieldCheck className="h-4 w-4 shrink-0 text-success" />
              Sessions are protected with HttpOnly cookies, CSRF tokens and rate limiting. Every sign-in is audited.
            </div>
          </div>
        </div>

        <footer className="px-6 pb-6 text-center text-[10px] text-muted-soft lg:px-8">
          BPanel · Multi-node hosting control panel
        </footer>
      </div>
    </div>
  );
}
