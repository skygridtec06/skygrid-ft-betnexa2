import { useState, useEffect } from 'react';
import { buildApiUrl } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Wallet, DollarSign, RefreshCw, Send, Loader2, Star, Trash2 } from 'lucide-react';

interface BalanceSnapshot {
  utilityAvailable: number | null;
  fetchedAt: string;
}

export const HeaderBalances = ({ adminPhone }: { adminPhone: string }) => {
  const [smsBalance, setSmsBalance] = useState<number | null>(null);
  const [loadingSms, setLoadingSms] = useState(false);
  const [smsError, setSmsError] = useState('');

  const [snapshot, setSnapshot] = useState<BalanceSnapshot | null>(null);
  const [loadingPaybill, setLoadingPaybill] = useState(false);
  const [paybillError, setPaybillError] = useState('');

  const [sendOpen, setSendOpen] = useState(false);
  const [recipientPhone, setRecipientPhone] = useState('');
  const [recipientChoice, setRecipientChoice] = useState('other');
  const [favoritePhones, setFavoritePhones] = useState<string[]>([]);
  const [loadingFavorites, setLoadingFavorites] = useState(false);
  const [favoriteAction, setFavoriteAction] = useState(false);
  const [favoriteError, setFavoriteError] = useState('');
  const [amount, setAmount] = useState('');
  const [remarks, setRemarks] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendSuccess, setSendSuccess] = useState('');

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

  const loadFavoritePhones = async () => {
    if (!adminPhone) return;
    setLoadingFavorites(true);
    setFavoriteError('');
    try {
      const response = await fetch(buildApiUrl(
        `/api/admin/daraja-b2c/favorites?phone=${encodeURIComponent(adminPhone)}`,
      ));
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to load favorite numbers');
      }

      const favorites: string[] = data.favorites || [];
      setFavoritePhones(favorites);
      if (favorites.length > 0) {
        setRecipientChoice(favorites[0]);
        setRecipientPhone(favorites[0]);
      } else {
        setRecipientChoice('other');
        setRecipientPhone('');
      }
    } catch (error) {
      setFavoriteError(error instanceof Error ? error.message : 'Failed to load favorite numbers');
    } finally {
      setLoadingFavorites(false);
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

      for (let attempt = 0; attempt < 12; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 5000));
        const latest = await fetchLatestPaybillBalance(data.requestedAt);
        if (latest.fresh) return;
      }
      throw new Error('Safaricom has not returned the latest paybill balance yet. Try refreshing again shortly.');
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

  useEffect(() => {
    if (sendOpen) void loadFavoritePhones();
  }, [sendOpen, adminPhone]);

  const handleRecipientChoice = (choice: string) => {
    setRecipientChoice(choice);
    setRecipientPhone(choice === 'other' ? '' : choice);
    setFavoriteError('');
  };

  const saveFavoritePhone = async () => {
    if (!recipientPhone.trim() || favoriteAction) return;
    setFavoriteAction(true);
    setFavoriteError('');
    try {
      const response = await fetch(buildApiUrl('/api/admin/daraja-b2c/favorites'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: adminPhone, recipientPhone }),
      });
      const data = await response.json();
      if (!response.ok || !data.success || !data.favorite) {
        throw new Error(data.error || 'Failed to save favorite number');
      }
      const nextFavorites = [...new Set([...favoritePhones, data.favorite])].sort();
      setFavoritePhones(nextFavorites);
      setRecipientChoice(data.favorite);
      setRecipientPhone(data.favorite);
    } catch (error) {
      setFavoriteError(error instanceof Error ? error.message : 'Failed to save favorite number');
    } finally {
      setFavoriteAction(false);
    }
  };

  const removeFavoritePhone = async () => {
    if (recipientChoice === 'other' || favoriteAction) return;
    setFavoriteAction(true);
    setFavoriteError('');
    try {
      const response = await fetch(buildApiUrl(
        `/api/admin/daraja-b2c/favorites/${encodeURIComponent(recipientChoice)}`,
      ), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: adminPhone }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to remove favorite number');
      }
      const nextFavorites = favoritePhones.filter((phone) => phone !== recipientChoice);
      setFavoritePhones(nextFavorites);
      setRecipientChoice('other');
      setRecipientPhone('');
    } catch (error) {
      setFavoriteError(error instanceof Error ? error.message : 'Failed to remove favorite number');
    } finally {
      setFavoriteAction(false);
    }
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
        body: JSON.stringify({ phone: adminPhone, recipientPhone, amount, remarks, confirm: true }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Failed to send payment');
      setSendSuccess(`Payment request accepted (ref: ${data.originatorConversationId})`);
      if (recipientChoice === 'other') setRecipientPhone('');
      setAmount('');
      setRemarks('');
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Failed to send payment');
    } finally {
      setSending(false);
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

      <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2">
        <DollarSign className="h-4 w-4 text-primary" />
        <span className="text-xs text-muted-foreground">Paybill:</span>
        <span className="text-sm font-bold text-foreground">
          {loadingPaybill ? '...' : paybillError ? '—' : (snapshot?.utilityAvailable != null ? `KSH ${snapshot.utilityAvailable.toLocaleString()}` : '—')}
        </span>
        <button onClick={refreshPaybillBalance} disabled={loadingPaybill} aria-label="Refresh paybill balance">
          <RefreshCw className={`h-3.5 w-3.5 text-muted-foreground ${loadingPaybill ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <Dialog open={sendOpen} onOpenChange={setSendOpen}>
        <DialogTrigger asChild>
          <Button variant="hero" size="sm">
            <Send className="mr-1 h-4 w-4" /> Send Money
          </Button>
        </DialogTrigger>
        <DialogContent className="w-[calc(100vw_-_2rem)] max-w-md max-h-[calc(100dvh_-_2rem)] overflow-y-auto p-4 sm:p-6">
          <DialogHeader className="text-center sm:text-left">
            <DialogTitle>Send Money (B2C Payout)</DialogTitle>
            <DialogDescription>Sends real money from the paybill to the recipient's M-Pesa number.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex gap-2">
              <select
                aria-label="Choose favorite recipient or other number"
                className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={recipientChoice}
                onChange={(event) => handleRecipientChoice(event.target.value)}
                disabled={loadingFavorites || favoriteAction}
              >
                {favoritePhones.map((phone) => (
                  <option key={phone} value={phone}>{phone}</option>
                ))}
                <option value="other">Other number</option>
              </select>
              {recipientChoice !== 'other' && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="Remove selected favorite number"
                  title="Remove favorite"
                  onClick={() => void removeFavoritePhone()}
                  disabled={favoriteAction}
                >
                  {favoriteAction ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              {recipientChoice === 'other' ? (
                <>
                  <Input
                    placeholder="Recipient phone (07XXXXXXXX)"
                    value={recipientPhone}
                    onChange={(e) => setRecipientPhone(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Save recipient as favorite"
                    title="Save number to shared favorites"
                    onClick={() => void saveFavoritePhone()}
                    disabled={!recipientPhone.trim() || favoriteAction}
                  >
                    {favoriteAction ? <Loader2 className="h-4 w-4 animate-spin" /> : <Star className="h-4 w-4" />}
                  </Button>
                </>
              ) : (
                <div className="flex h-10 w-full items-center rounded-md border border-input bg-muted/40 px-3 text-sm text-foreground">
                  {recipientPhone}
                </div>
              )}
            </div>
            {favoriteError && <p role="alert" className="text-xs text-destructive">{favoriteError}</p>}
            <p className="text-xs text-muted-foreground">
              Favorite numbers are shared across admin devices. Use “Other number” for a one-time recipient.
            </p>
            <Input placeholder="Amount (KSH; minimum 10)" type="number" min={10} value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Input placeholder="Remarks (optional)" value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            <Button className="w-full" onClick={handleSendClick} disabled={sending}>
              {sending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Send className="mr-1 h-4 w-4" />}
              {sending ? 'Sending...' : 'Send'}
            </Button>
            {sendError && <p role="alert" className="text-xs text-destructive">{sendError}</p>}
            {sendSuccess && <p className="text-xs text-green-500">{sendSuccess}</p>}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};
