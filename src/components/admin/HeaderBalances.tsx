import { useState, useEffect } from 'react';
import { buildApiUrl } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Wallet, DollarSign, RefreshCw, Send, Loader2, LockKeyhole, UnlockKeyhole } from 'lucide-react';

interface BalanceSnapshot {
  utilityAvailable: number | null;
  fetchedAt: string;
}

const PAYBILL_BALANCE_CACHE_KEY = 'admin-paybill-balance-snapshot';
const PAYBILL_BALANCE_POLL_INTERVAL_MS = 3000;
const PAYBILL_BALANCE_MAX_POLLS = 4;
const DEFAULT_B2C_RECIPIENT_PHONE = '0740176944';

function readCachedPaybillBalance(): BalanceSnapshot | null {
  try {
    const cached = window.localStorage.getItem(PAYBILL_BALANCE_CACHE_KEY);
    if (!cached) return null;

    const snapshot = JSON.parse(cached) as BalanceSnapshot;
    if (
      typeof snapshot.utilityAvailable !== 'number'
      || !Number.isFinite(snapshot.utilityAvailable)
      || typeof snapshot.fetchedAt !== 'string'
      || !Number.isFinite(Date.parse(snapshot.fetchedAt))
    ) {
      return null;
    }
    return snapshot;
  } catch (error) {
    console.warn('Failed to read cached paybill balance:', error);
    return null;
  }
}

export const HeaderBalances = ({ adminPhone }: { adminPhone: string }) => {
  const [smsBalance, setSmsBalance] = useState<number | null>(null);
  const [loadingSms, setLoadingSms] = useState(false);
  const [smsError, setSmsError] = useState('');

  const [snapshot, setSnapshot] = useState<BalanceSnapshot | null>(() => readCachedPaybillBalance());
  const [loadingPaybill, setLoadingPaybill] = useState(false);
  const [paybillError, setPaybillError] = useState('');

  const [sendOpen, setSendOpen] = useState(false);
  const [recipientPhone, setRecipientPhone] = useState(DEFAULT_B2C_RECIPIENT_PHONE);
  const [recipientEditable, setRecipientEditable] = useState(false);
  const [showRecipientPassword, setShowRecipientPassword] = useState(false);
  const [recipientPassword, setRecipientPassword] = useState('');
  const [changePasswordInput, setChangePasswordInput] = useState('');
  const [authorizingRecipientChange, setAuthorizingRecipientChange] = useState(false);
  const [recipientChangeError, setRecipientChangeError] = useState('');
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendSuccess, setSendSuccess] = useState('');

  useEffect(() => {
    if (!snapshot) return;
    try {
      window.localStorage.setItem(PAYBILL_BALANCE_CACHE_KEY, JSON.stringify(snapshot));
    } catch (error) {
      console.warn('Failed to cache paybill balance:', error);
    }
  }, [snapshot]);

  const fetchSmsBalance = async () => {
    if (!adminPhone) return;
    setLoadingSms(true);
    setSmsError('');
    try {
      const response = await fetch(buildApiUrl(`/api/admin/sms-balance?phone=${encodeURIComponent(adminPhone)}`));
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Failed to load SMS balance');
      setSmsBalance(typeof data.balance === 'number' ? data.balance : null);
    } catch (error) {
      setSmsError(error instanceof Error ? error.message : 'Failed to load SMS balance');
    } finally {
      setLoadingSms(false);
    }
  };

  const fetchLatestPaybillBalance = async (since?: string) => {
    if (!adminPhone) throw new Error('Admin phone is required to fetch paybill balance');
    const params = new URLSearchParams({ phone: adminPhone });
    if (since) params.set('since', since);
    const response = await fetch(buildApiUrl(`/api/admin/daraja-b2c/balance/latest?${params.toString()}`));
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || 'Failed to load balance');
    if (data.snapshot) setSnapshot(data.snapshot);
    return data;
  };

  const loadLatestPaybillBalance = async () => {
    if (!adminPhone) return;
    setLoadingPaybill(true);
    setPaybillError('');
    try {
      await fetchLatestPaybillBalance();
    } catch (error) {
      setPaybillError(error instanceof Error ? error.message : 'Failed to load balance');
    } finally {
      setLoadingPaybill(false);
    }
  };

  const refreshPaybillBalance = async () => {
    if (!adminPhone) {
      setPaybillError('Admin phone is required to fetch paybill balance');
      return;
    }
    setLoadingPaybill(true);
    setPaybillError('');
    try {
      const response = await fetch(buildApiUrl('/api/admin/daraja-b2c/balance'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: adminPhone }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Failed to request balance');

      for (let attempt = 0; attempt < PAYBILL_BALANCE_MAX_POLLS; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, PAYBILL_BALANCE_POLL_INTERVAL_MS));
        const latest = await fetchLatestPaybillBalance(data.requestedAt);
        if (latest.fresh) return;
      }
      throw new Error('Safaricom has not returned a new balance within 12 seconds. The last confirmed balance remains displayed; try refreshing again shortly.');
    } catch (error) {
      setPaybillError(error instanceof Error ? error.message : 'Failed to request balance');
    } finally {
      setLoadingPaybill(false);
    }
  };

  // Load both balances on every mount (i.e. every page refresh), independent of which tab is active
  useEffect(() => {
    if (adminPhone) {
      void fetchSmsBalance();
      void loadLatestPaybillBalance();
    }
  }, [adminPhone]);

  const authorizeRecipientChange = async () => {
    if (!changePasswordInput || authorizingRecipientChange) return;
    setAuthorizingRecipientChange(true);
    setRecipientChangeError('');
    try {
      const response = await fetch(buildApiUrl('/api/admin/daraja-b2c/authorize-recipient-change'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: adminPhone, password: changePasswordInput }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Recipient change authorization failed');
      }

      setRecipientPassword(changePasswordInput);
      setRecipientPhone('');
      setRecipientEditable(true);
      setShowRecipientPassword(false);
      setChangePasswordInput('');
    } catch (error) {
      setRecipientChangeError(error instanceof Error ? error.message : 'Recipient change authorization failed');
    } finally {
      setAuthorizingRecipientChange(false);
    }
  };

  const lockRecipientNumber = () => {
    setRecipientPhone(DEFAULT_B2C_RECIPIENT_PHONE);
    setRecipientEditable(false);
    setRecipientPassword('');
    setRecipientChangeError('');
  };

  const handleSendClick = async () => {
    setSendError('');
    setSendSuccess('');
    if (!recipientPhone.trim() || !amount.trim()) {
      setSendError('Recipient phone and amount are required');
      return;
    }
    if (!(parseFloat(amount) > 0)) {
      setSendError('Amount must be a positive number');
      return;
    }
    if (Math.round(parseFloat(amount)) < 10) {
      setSendError('M-Pesa B2C payouts must be at least KSH 10');
      return;
    }

    setSending(true);
    try {
      const response = await fetch(buildApiUrl('/api/admin/daraja-b2c/send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: adminPhone,
          recipientPhone,
          amount,
          confirm: true,
          recipientChangePassword: recipientEditable ? recipientPassword : undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Failed to send payment');
      setSendSuccess(`Payment request accepted (ref: ${data.originatorConversationId})`);
      setAmount('');
      lockRecipientNumber();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Failed to send payment');
    } finally {
      setSending(false);
    }
  };

  const handleSendDialogOpenChange = (open: boolean) => {
    setSendOpen(open);
    if (!open) {
      setRecipientPhone(DEFAULT_B2C_RECIPIENT_PHONE);
      setRecipientEditable(false);
      setShowRecipientPassword(false);
      setRecipientPassword('');
      setChangePasswordInput('');
      setRecipientChangeError('');
      setAmount('');
      setSendError('');
      setSendSuccess('');
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2">
        <Wallet className="h-4 w-4 text-primary" />
        <span className="text-xs text-muted-foreground">SMS:</span>
        <span className="text-sm font-bold text-foreground">
          {loadingSms ? '...' : smsError ? '—' : (smsBalance !== null ? smsBalance.toLocaleString() : '—')}
        </span>
        <button onClick={fetchSmsBalance} disabled={loadingSms} aria-label="Refresh SMS balance">
          <RefreshCw className={`h-3.5 w-3.5 text-muted-foreground ${loadingSms ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="flex flex-col items-start gap-1">
        <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2">
          <DollarSign className="h-4 w-4 text-primary" />
          <span className="text-xs text-muted-foreground">Paybill:</span>
          <span
            className="text-sm font-bold text-foreground"
            title={snapshot
              ? `Last confirmed by Safaricom: ${new Date(snapshot.fetchedAt).toLocaleString()}`
              : 'No confirmed balance snapshot yet'}
          >
            {snapshot?.utilityAvailable != null ? `KSH ${snapshot.utilityAvailable.toLocaleString()}` : '—'}
          </span>
          <button
            onClick={refreshPaybillBalance}
            disabled={loadingPaybill}
            aria-label={loadingPaybill ? 'Refreshing paybill balance; showing last confirmed balance' : 'Refresh paybill balance'}
            title={loadingPaybill ? 'Showing the last confirmed balance while Safaricom processes the refresh' : 'Refresh paybill balance'}
          >
            <RefreshCw className={`h-3.5 w-3.5 text-muted-foreground ${loadingPaybill ? 'animate-spin' : ''}`} />
          </button>
        </div>
        {paybillError && <p role="alert" className="max-w-xs text-xs text-destructive">{paybillError}</p>}
      </div>

      <Dialog open={sendOpen} onOpenChange={handleSendDialogOpenChange}>
        <DialogTrigger asChild>
          <Button variant="hero" size="sm">
            <Send className="mr-1 h-4 w-4" /> Send Money
          </Button>
        </DialogTrigger>
        <DialogContent className="w-[calc(100vw_-_2rem)] max-w-md max-h-[calc(100dvh_-_2rem)] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Send Money</DialogTitle>
            <DialogDescription>Send a payout from the business paybill.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="b2c-recipient-phone" className="text-sm font-medium text-foreground">Recipient number</label>
              <div className="flex gap-2">
                <Input
                  id="b2c-recipient-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={recipientPhone}
                  onChange={(event) => setRecipientPhone(event.target.value)}
                  readOnly={!recipientEditable}
                  className={!recipientEditable ? 'bg-muted/40' : ''}
                  placeholder="07XXXXXXXX"
                />
                <Button
                  type="button"
                  className={recipientEditable ? '' : 'bg-emerald-600 text-white hover:bg-emerald-700'}
                  variant={recipientEditable ? 'outline' : 'default'}
                  onClick={() => {
                    if (recipientEditable) {
                      lockRecipientNumber();
                    } else {
                      setShowRecipientPassword(true);
                      setRecipientChangeError('');
                    }
                  }}
                >
                  {recipientEditable ? <LockKeyhole className="mr-2 h-4 w-4" /> : <UnlockKeyhole className="mr-2 h-4 w-4" />}
                  {recipientEditable ? 'Lock' : 'Change'}
                </Button>
              </div>
            </div>

            {showRecipientPassword && (
              <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
                <label htmlFor="b2c-recipient-password" className="text-sm font-medium text-foreground">
                  Authorization password
                </label>
                <Input
                  id="b2c-recipient-password"
                  type="password"
                  autoComplete="current-password"
                  value={changePasswordInput}
                  onChange={(event) => setChangePasswordInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void authorizeRecipientChange();
                  }}
                  placeholder="Enter password to change recipient"
                  disabled={authorizingRecipientChange}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setShowRecipientPassword(false);
                      setChangePasswordInput('');
                      setRecipientChangeError('');
                    }}
                    disabled={authorizingRecipientChange}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={() => void authorizeRecipientChange()}
                    disabled={!changePasswordInput || authorizingRecipientChange}
                  >
                    {authorizingRecipientChange ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UnlockKeyhole className="mr-2 h-4 w-4" />}
                    {authorizingRecipientChange ? 'Checking...' : 'Unlock'}
                  </Button>
                </div>
                {recipientChangeError && <p role="alert" className="text-sm text-destructive">{recipientChangeError}</p>}
              </div>
            )}

            {recipientEditable && (
              <p className="text-xs text-muted-foreground">
                Recipient change is authorized for this payout only. Locking or closing this form restores the default number.
              </p>
            )}

            <div className="space-y-2">
              <label htmlFor="b2c-send-amount" className="text-sm font-medium text-foreground">Amount (KSH)</label>
              <Input
                id="b2c-send-amount"
                type="number"
                min={10}
                step={1}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="Minimum KSH 10"
              />
            </div>
            <Button className="w-full" onClick={handleSendClick} disabled={sending || authorizingRecipientChange}>
              {sending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Send className="mr-1 h-4 w-4" />}
              {sending ? 'Sending...' : 'Send Money'}
            </Button>
            {sendError && <p role="alert" className="text-xs text-destructive">{sendError}</p>}
            {sendSuccess && <p className="text-xs text-green-500">{sendSuccess}</p>}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};
