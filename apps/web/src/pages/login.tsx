import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, EyeOff, Fingerprint, KeyRound, Loader2, LockKeyhole, ServerCog, ShieldCheck } from 'lucide-react';
import { useAuth, TwoFactorRequired } from '../lib/auth';
import { apiErrorDetails, apiErrorMessage } from '../lib/api';
import { usePublicBranding } from '../lib/use-branding';
import { BrandLogo, BrandMark } from '../components/brand';
import { Button, Field, Input, Switch } from '../components/ui';
import { cn } from '../lib/utils';

export function LoginPage() {
  const { session, login, verifyTwoFactor, loading } = useAuth();
  const branding = usePublicBranding();
  const panelName = branding.data?.panel_name || 'BPanel';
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

  useEffect(() => {
    document.title = panelName;
  }, [panelName]);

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
      <div className="relative hidden overflow-hidden border-r border-border bg-[var(--sidebar)] text-foreground lg:flex lg:flex-col">
        <div className="relative z-10 flex h-full flex-col p-10 xl:p-14">
          <div className="flex items-center gap-2.5">
            {branding.data?.logo_url ? (
              <BrandLogo src={branding.data.logo_url} name={panelName} size={36} showWordmark={branding.data?.show_wordmark !== false} />
            ) : (
              <>
                <BrandMark size={36} name={panelName} />
                {branding.data?.show_wordmark !== false && (
                  <div>
                    <p className="text-[17px] font-semibold tracking-[-0.03em]">{panelName}</p>
                    <p className="text-[10px] uppercase tracking-[0.16em] text-muted">Hosting control plane</p>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="mt-auto max-w-xl">
            <h1 className="text-balance text-[44px] font-semibold leading-[1.05] tracking-[-0.045em] xl:text-[54px]">
              Hosting control,
              <br />
              <span className="text-primary">without the noise.</span>
            </h1>
            <p className="mt-6 max-w-md text-[15px] leading-relaxed text-muted">
              Accounts, domains, mail, databases and security across your fleet — in one quiet, auditable workspace.
            </p>

            <div className="mt-12 max-w-md divide-y divide-border border-y border-border">
              {[
                { icon: ServerCog, title: 'Multi-node by design', text: 'Provision across servers with signed agents.' },
                { icon: ShieldCheck, title: 'Kernel-enforced limits', text: 'cgroups v2, quotas and per-account isolation.' },
                { icon: Fingerprint, title: 'Auditable by default', text: 'Every sensitive action lands in a hash-chained log.' },
              ].map((f) => (
                <div key={f.title} className="flex items-start gap-3 py-4">
                  <f.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
                  <div>
                    <p className="text-[13px] font-medium text-foreground">{f.title}</p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{f.text}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-8 flex items-center gap-5 text-[11px] text-muted">
              <span className="flex items-center gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 text-success" /> Argon2id</span>
              <span className="flex items-center gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 text-success" /> TOTP 2FA</span>
              <span className="flex items-center gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 text-success" /> CSRF + RBAC</span>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between pt-10 text-[10px] text-muted-soft">
            <span>© {new Date().getFullYear()} {panelName}</span>
            <span>Rust agents · Node.js control plane</span>
          </div>
        </div>
      </div>

      <div className="flex min-h-screen flex-col bg-background">
        <div className="flex items-center justify-between p-6 lg:p-8">
          <div className="flex items-center gap-2 lg:hidden">
            {branding.data?.logo_url ? (
              <BrandLogo src={branding.data.logo_url} name={panelName} size={30} showWordmark={branding.data?.show_wordmark !== false} />
            ) : (
              <>
                <BrandMark size={30} name={panelName} />
                {branding.data?.show_wordmark !== false && <span className="text-[15px] font-semibold tracking-[-0.02em]">{panelName}</span>}
              </>
            )}
          </div>
          <div className="ml-auto text-[11px] text-muted">
            Need help? <a className="font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground" href={branding.data?.support_url || 'mailto:support@bpanel.local'}>Contact support</a>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center px-6 pb-16 pt-4">
          <div className="w-full max-w-[400px] animate-fade-up">
            <div className="mb-8">
              <div className="mb-5">
                {challenge ? <LockKeyhole className="h-5 w-5 text-primary" /> : <KeyRound className="h-5 w-5 text-primary" />}
              </div>
              <h2 className="text-[28px] font-semibold tracking-[-0.035em]">{challenge ? 'Two-factor verification' : 'Welcome back'}</h2>
              <p className="mt-1.5 text-[13px] text-muted">
                {challenge ? 'Enter the 6-digit code from your authenticator app to continue.' : `Sign in to your ${panelName} account to continue.`}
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
                  <Switch checked={remember} onCheckedChange={setRemember} label="Keep me signed in" />
                  <span className="text-[12px] text-muted">Contact your administrator to reset</span>
                </div>

                <Button type="submit" size="lg" className="mt-2 w-full" loading={submitting} disabled={submitting}>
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
          {panelName} · Multi-node hosting control panel
        </footer>
      </div>
    </div>
  );
}
