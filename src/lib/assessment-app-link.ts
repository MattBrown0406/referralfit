import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import { supabase } from './supabase';

const appOrigin = 'https://app.referralfit.com';
const locator = /^\/open\/assessment#([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;

export function assessmentIdFromUrl(url: string, origin = appOrigin): string | null {
  if (!url.startsWith(origin + '/open/assessment#')) return null;
  return locator.exec(url.slice(origin.length))?.[1].toLowerCase() ?? null;
}

type Link = { id: string; at: number; owner?: string };
type Destination = { target: 'assessment'; assessmentId: string; caseId: string; at: number };

// Keep a cold launch in memory during login. Never use a URL to authenticate,
// select a workspace, or supply a case ID. Resolve it under the signed-in user's RLS.
export function useAssessmentAppLink(userId: string | undefined, ready: boolean, navigate: (nav: Destination) => void) {
  const [pending, setPending] = useState<Link | null>(null);
  const account = useRef(userId);
  account.current = userId;
  useEffect(() => {
    const accept = (id: string) => setPending({ id, at: Date.now(), owner: account.current });
    if (Platform.OS === 'web') {
      const readLocation = () => {
        const id = assessmentIdFromUrl(window.location.href, window.location.origin);
        if (!id) return;
        accept(id);
        window.history.replaceState(window.history.state, '', '/');
      };
      readLocation();
      window.addEventListener('hashchange', readLocation);
      return () => window.removeEventListener('hashchange', readLocation);
    }
    let ignoreInitial = false;
    const sub = Linking.addEventListener('url', ({ url }) => {
      const id = assessmentIdFromUrl(url);
      if (!id) return;
      ignoreInitial = true;
      accept(id);
    });
    void Linking.getInitialURL().then(url => {
      const id = url && assessmentIdFromUrl(url);
      if (id && !ignoreInitial) accept(id);
    }).catch(() => undefined);
    return () => { ignoreInitial = true; sub.remove(); };
  }, []);

  useEffect(() => {
    if (!pending) return;
    if ((pending.owner && pending.owner !== userId) || Date.now() - pending.at > 600_000) {
      setPending(null);
      return;
    }
    if (!userId) return;
    if (!pending.owner) {
      setPending({ ...pending, owner: userId });
      return;
    }
    if (!ready) return;
    let active = true;
    void (async () => {
      let caseId: string | undefined;
      try {
        const { data, error } = await supabase.from('family_assessments')
          .select('case_id').eq('id', pending.id).in('status', ['submitted', 'started']).maybeSingle();
        if (!error) caseId = data?.case_id;
      } catch { /* Same message for offline, deleted and inaccessible assessments. */ }
      if (!active || account.current !== userId) return;
      setPending(null);
      if (caseId) navigate({ target: 'assessment', caseId, assessmentId: pending.id, at: Date.now() });
      else Alert.alert('Assessment unavailable', 'Check your connection and your practice account, then reopen the email link.');
    })();
    return () => { active = false; };
  }, [pending, userId, ready, navigate]);
}
