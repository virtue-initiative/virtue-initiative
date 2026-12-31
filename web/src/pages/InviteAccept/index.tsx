import { useEffect, useState } from 'preact/hooks';
import { api as rawApi, PartnerInviteValidation } from '../../utils/api/api';
import { describeError, useAPIContext } from '../../utils/api';
import { Alert, Button, Card, SegmentedControl } from '@virtueinitiative/shared-web';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { t, tx } from '../../generated/text';
import '../../styles/email-link.css';

function navigate(path: string) {
  if (typeof window === 'undefined') return;
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

const FREQUENCY_SEGMENTS = [
  { label: t('web.invite.frequency_daily'), value: 'daily' },
  { label: t('web.invite.frequency_weekly'), value: 'weekly' },
];

type InviteState =
  | { status: 'loading' }
  | { status: 'success'; ownerName?: string; ownerEmail: string; askFrequency: boolean }
  | { status: 'error'; message: string | null };

export function InviteAccept() {
  useDocumentTitle(t('web.invite.document_title'));
  const apiClient = useAPIContext();
  const [state, setState] = useState<InviteState>({ status: 'loading' });
  const [frequency, setFrequency] = useState<'daily' | 'weekly'>('weekly');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !apiClient) return;
    const token = new URLSearchParams(window.location.search).get('partner_token');
    if (!token) {
      setState({ status: 'error', message: t('web.invite.missing_token') });
      return;
    }

    let owner: PartnerInviteValidation['owner'] | null = null;
    let hadAccepted = true;

    rawApi
      .validatePartnerInvite(token)
      .then((validation) => {
        owner = validation.owner;
      })
      .catch(() => {})
      .then(() => rawApi.getPartners())
      .then((partners) => {
        hadAccepted = partners.watching.some((p) => p.status === 'accepted');
      })
      .catch(() => {})
      .then(() => apiClient.acceptInvite(token))
      .then(() => {
        setState({
          status: 'success',
          ownerName: owner?.name,
          ownerEmail: owner?.email ?? '',
          askFrequency: !hadAccepted,
        });
      })
      .catch((err: unknown) => {
        setState({
          status: 'error',
          message: describeError(err, t('web.invite.accept_error_fallback')),
        });
      });
  }, [apiClient]);

  const saveFrequency = async () => {
    if (!apiClient) return;
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient.updateSettings({ settings: { email_frequency: frequency } });
      navigate('/');
    } catch (err) {
      setSaveError(describeError(err, t('web.invite.save_error_fallback')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="email-link-page">
      <Card class="email-link-card">
        {state.status === 'loading' && <p>{t('web.invite.loading')}</p>}
        {state.status === 'success' && (
          <>
            <h2>{t('web.invite.success_heading')}</h2>
            <p>
              {tx(
                'web.invite.accepted',
                { owner: (words) => <strong>{words}</strong> },
                { owner: state.ownerName ?? state.ownerEmail },
              )}
            </p>
            {state.askFrequency ? (
              <>
                <p>{t('web.invite.frequency_intro')}</p>
                {saveError && <Alert variant="error">{saveError}</Alert>}
                <SegmentedControl
                  class="email-link-frequency"
                  size="tall"
                  segments={FREQUENCY_SEGMENTS}
                  value={frequency}
                  onChange={(value) => setFrequency(value as 'daily' | 'weekly')}
                />
                <Button variant="primary" type="button" onClick={saveFrequency} disabled={saving}>
                  {t('web.invite.frequency_done')}
                </Button>
                <p>
                  {tx('web.invite.frequency_change', {
                    settings: (words) => (
                      <a
                        href="/settings"
                        onClick={(e) => {
                          e.preventDefault();
                          navigate('/settings');
                        }}
                      >
                        {words}
                      </a>
                    ),
                  })}
                </p>
              </>
            ) : (
              <Button variant="primary" type="button" onClick={() => navigate('/')}>
                {t('web.invite.back_to_dashboard_success')}
              </Button>
            )}
          </>
        )}
        {state.status === 'error' && (
          <>
            <h2>{t('web.invite.error_heading')}</h2>
            {state.message && <p>{state.message}</p>}
            <Button variant="primary" type="button" onClick={() => navigate('/')}>
              {t('web.invite.back_to_dashboard_error')}
            </Button>
          </>
        )}
      </Card>
    </div>
  );
}
