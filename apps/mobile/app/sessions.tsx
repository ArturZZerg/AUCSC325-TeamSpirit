import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { accountSessionRevokedSchema, accountSessionsSchema, type AccountSession } from '@campusflow/contracts';
import { BackLink, Button, Card, colors, Screen, State } from '@/components/ui';
import { api, json } from '@/lib/api';
import { useSessionStore } from '@/store/session';

const formatDate = (value: string) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export default function SessionsScreen() {
  const session = useSessionStore(state => state.session);
  return session ? <SessionsContent key={session.accessToken} session={session}/> : null;
}

function SessionsContent({ session }: { session: NonNullable<ReturnType<typeof useSessionStore.getState>['session']> }) {
  const router = useRouter();
  const [sessions, setSessions] = useState<AccountSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [confirmAll, setConfirmAll] = useState(false);
  const attached = useRef(true);
  const isCurrent = () => attached.current && useSessionStore.getState().session?.accessToken === session.accessToken;

  useEffect(() => () => { attached.current = false; }, []);
  useEffect(() => {
    void load();
    async function load() {
      setLoading(true); setMessage(undefined);
      try {
        const result = accountSessionsSchema.safeParse(await api('/auth/sessions', { cache: 'no-store' }));
        if (!result.success) throw new Error('The server returned an invalid session list. Try again.');
        if (isCurrent()) setSessions(result.data.sessions);
      } catch (error) {
        if (isCurrent()) setMessage(error instanceof Error ? error.message : 'Could not load active sessions. Try again.');
      } finally { if (isCurrent()) setLoading(false); }
    }
  }, [session.accessToken]);

  const revoke = async (item: AccountSession) => {
    if (busy || !isCurrent()) return;
    setBusy(item.id); setMessage(undefined);
    try {
      const result = accountSessionRevokedSchema.safeParse(await api(`/auth/sessions/${item.id}`, json('DELETE')));
      if (!result.success) throw new Error('The server did not confirm that session was signed out.');
      if (item.current) { await useSessionStore.getState().signOut(); return; }
      setSessions(current => current.filter(candidate => candidate.id !== item.id));
    } catch (error) { if (isCurrent()) setMessage(error instanceof Error ? error.message : 'Could not sign out that session. Try again.'); }
    finally { if (isCurrent()) setBusy(undefined); }
  };

  const revokeAll = async () => {
    if (busy || !isCurrent()) return;
    setBusy('all'); setMessage(undefined);
    try {
      const result = accountSessionRevokedSchema.safeParse(await api('/auth/sessions/revoke-all', json('POST')));
      if (!result.success) throw new Error('The server did not confirm the sign-out. Try again.');
      await useSessionStore.getState().signOut();
    } catch (error) { if (isCurrent()) setMessage(error instanceof Error ? error.message : 'Could not sign out everywhere. Try again.'); }
    finally { if (isCurrent()) setBusy(undefined); }
  };

  return <Screen safeArea edges={['top', 'left', 'right']}><ScrollView contentContainerStyle={styles.page}>
    <BackLink to="Settings" disabled={!!busy} onPress={() => router.replace('/settings')}/>
    <View style={styles.heading}><Text style={styles.eyebrow}>ACCOUNT SECURITY</Text><Text accessibilityRole="header" style={styles.title}>Active sessions</Text>
      <Text style={styles.subtitle}>Review where your CampusFlow account is signed in. Revoking a session removes its server access immediately.</Text></View>
    {loading ? <State loading/> : <>
      <Card><Text style={styles.section}>Signed-in sessions</Text><Text style={styles.muted}>Session tokens are never shown here. This list only includes sessions that are still active and have not expired.</Text>
        <View style={styles.list}>{sessions.map(item => <View key={item.id} style={styles.session}>
          <View style={styles.sessionCopy}><Text style={styles.sessionTitle}>{item.current ? 'This device' : 'Signed-in session'}</Text>
            <Text style={styles.muted}>Started {formatDate(item.createdAt)}</Text><Text style={styles.muted}>Expires {formatDate(item.expiresAt)}</Text></View>
          <Button title={busy === item.id ? 'Signing out…' : item.current ? 'Sign out' : 'Revoke'} tone="plain" disabled={!!busy} onPress={() => void revoke(item)}/>
        </View>)}</View>
        {!sessions.length && <Text style={styles.muted}>No active sessions were found. Sign in again if this looks unexpected.</Text>}
      </Card>
      {!confirmAll ? <Card><Text style={styles.section}>Sign out everywhere</Text><Text style={styles.muted}>Use this if you lost a device or think someone else may have access. This also signs out this device.</Text>
        <Button title="Sign out everywhere" tone="danger" disabled={!!busy} onPress={() => setConfirmAll(true)}/></Card>
        : <Card><Text style={styles.section}>Sign out of every session?</Text><Text style={styles.muted}>All active sessions will lose access immediately, including this device. You will return to the sign-in screen.</Text>
          <Button title={busy === 'all' ? 'Signing out…' : 'Confirm sign out everywhere'} tone="danger" disabled={!!busy} onPress={() => void revokeAll()}/>
          <Button title="Keep my sessions" tone="plain" disabled={!!busy} onPress={() => setConfirmAll(false)}/></Card>}
    </>}
    {message && <Text accessibilityRole="alert" style={styles.message}>{message}</Text>}
  </ScrollView></Screen>;
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 16, width: '100%', maxWidth: 680, alignSelf: 'center' },
  heading: { gap: 8, paddingVertical: 8 }, eyebrow: { color: colors.moss, fontWeight: '800', letterSpacing: 1.4, fontSize: 12 },
  title: { color: colors.ink, fontSize: 30, fontWeight: '800' }, subtitle: { color: colors.muted, lineHeight: 21 },
  section: { color: colors.ink, fontSize: 20, fontWeight: '800' }, muted: { color: colors.muted, lineHeight: 21 },
  list: { gap: 12 }, session: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  sessionCopy: { flex: 1, gap: 2 }, sessionTitle: { color: colors.ink, fontWeight: '700', fontSize: 16 }, message: { color: colors.ink, lineHeight: 21, padding: 12, backgroundColor: colors.sage, borderRadius: 12 },
});
