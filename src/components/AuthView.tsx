import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, AlertCircle, ArrowLeft, Utensils } from 'lucide-react';
import { BrandMark } from './BrandMark.tsx';
import { setAccessToken, submitAuthRequest } from '../lib/api.ts';
import type { AuthMode, AuthSessionPayload } from '../shared/types.ts';

interface AuthViewProps {
  onBackToChat: () => void;
  onAuthenticated: (session: AuthSessionPayload) => void;
}

const AUTH_EDITORIAL_IMAGE = '/src/assets/images/twiggy_genie_auth_editorial_1797867021915.jpg';

export function AuthView({ onBackToChat, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [errorState, setErrorState] = useState<{ code: string; message: string } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorState(null);

    const result = await submitAuthRequest(mode, {
      ...(mode === 'signup' ? { fullName } : {}),
      email,
      password,
    });

    setSubmitting(false);
    if (!result.ok || !result.data) {
      setErrorState({
        code: result.error?.code ?? 'REQUEST_FAILED',
        message:
          result.error?.message ?? 'Authentication request failed. Please check your details.',
      });
      return;
    }

    setAccessToken(result.data.token);
    onAuthenticated(result.data);
  };

  return (
    <div className="h-full overflow-y-auto bg-[#FAF7F2] px-4 sm:px-8 py-6 sm:py-8">
      <div className="max-w-4xl mx-auto animate-gentle-in">
        <button
          type="button"
          onClick={onBackToChat}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#665B52] hover:text-[#1F1A17] mb-6 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to chat</span>
        </button>

        <div className="grid grid-cols-1 md:grid-cols-2 rounded-3xl overflow-hidden bg-white border border-[#E5DDD0] items-stretch">
          <div className="relative min-h-[220px] md:min-h-[520px] bg-[#F2ECE3] overflow-hidden">
            {imageFailed ? (
              <div className="w-full h-full flex items-center justify-center text-[#665B52]">
                <Utensils className="w-8 h-8 text-[#E05314]" />
              </div>
            ) : (
              <img
                src={AUTH_EDITORIAL_IMAGE}
                alt="Handcrafted terracotta bowl of saffron rice with herbs and whole spices on cream stone"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
                className="w-full h-full object-cover"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[#1F1A17]/75 via-[#1F1A17]/20 to-transparent" />
            <div className="absolute bottom-0 left-0 right-0 p-6 sm:p-8 text-white">
              <div className="flex items-center gap-2.5 mb-3">
                <BrandMark className="w-7 h-7" />
                <span className="font-display text-lg font-bold tracking-tight">
                  Twiggy Genie
                </span>
              </div>
              <p className="text-sm text-white/90 leading-relaxed max-w-xs">
                Every cart, order confirmation, and chat session is scoped to your signed-in
                account and protected with Bearer JWT authentication.
              </p>
            </div>
          </div>

          <div className="p-6 sm:p-9 flex flex-col justify-center">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] w-fit mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setErrorState(null);
                }}
                className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-[#1F1A17] shadow-sm'
                    : 'text-[#665B52] hover:text-[#1F1A17]'
                }`}
              >
                Log in
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setErrorState(null);
                }}
                className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-white text-[#1F1A17] shadow-sm'
                    : 'text-[#665B52] hover:text-[#1F1A17]'
                }`}
              >
                Sign up
              </button>
            </div>

            <h1 className="font-display text-2xl font-bold text-[#1F1A17] tracking-tight">
              {mode === 'login' ? 'Welcome back' : 'Create your account'}
            </h1>
            <p className="text-sm text-[#665B52] mt-1">
              {mode === 'login'
                ? 'Sign in to access your profile, dietary guardrails, and isolated account data.'
                : 'Accounts are hashed with scrypt and persisted in PostgreSQL.'}
            </p>

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {mode === 'signup' && (
                <label className="block">
                  <span className="text-xs font-medium text-[#1F1A17]">Full name</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your name"
                    autoComplete="name"
                    className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:border-[#E05314] focus:outline-none"
                  />
                </label>
              )}

              <label className="block">
                <span className="text-xs font-medium text-[#1F1A17]">Email</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:border-[#E05314] focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-[#1F1A17]">Password</span>
                <div className="relative mt-1.5">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'signup' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter password'}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:border-[#E05314] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C8076] hover:text-[#1F1A17]"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>

              {errorState && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] px-4 py-3 flex items-start gap-2.5 text-sm"
                >
                  <AlertCircle className="w-4 h-4 text-[#E05314] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-[#1F1A17] leading-relaxed">{errorState.message}</p>
                    <p className="font-mono text-xs text-[#8C8076] mt-0.5">{errorState.code}</p>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full px-4 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] disabled:opacity-60 text-white text-sm font-medium transition-colors"
              >
                {submitting
                  ? mode === 'login'
                    ? 'Signing in...'
                    : 'Creating account...'
                  : mode === 'login'
                    ? 'Log in'
                    : 'Create account'}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
