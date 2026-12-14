import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { COLORS as C } from '../../app/theme';
import type { AppModel } from '../../app/useAppModel';
import { supabase } from '../supabase';
import { captureInteractionScope } from '../interaction-scope';
import { newUuid } from '../cases';
import { fetchAllPages } from '../paging';
import { isDay } from '../case-release-rules';
import { readEngagements, type Engagement } from '../practice-work';

export type Item = {
  id: string;
  kind:
    | 'conference'
    | 'agenda'
    | 'relationship'
    | 'care'
    | 'goal'
    | 'progress'
    | 'checkin'
    | 'time'
    | 'expense';
  title: string;
  day: string;
  details: Record<string, string>;
  version: number;
  done: boolean;
  case_id?: string;
  partner_id?: string;
  parent_id?: string;
  author?: string;
};
export type Visit = {
  id: string;
  case_id: string;
  practitioner: string;
  service: string;
  state: string;
  starts: string;
  minutes: number;
  travel: number;
  miles: number;
  version: number;
  engagement_id?: string;
};
type Edit = Pick<Item, 'kind' | 'title' | 'day'> & Partial<Item>;
function useData(app: AppModel) {
  const org = app.activeOrgIdRef.current,
    actor = app.activeUserId;
  const [store, setStore] = useState<{
    items: Item[];
    visits: Visit[];
    services: Engagement[];
    attending: Set<string>;
  }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const version = useRef(0),
    lock = useRef(false);
  async function reload() {
    const n = ++version.current;
    if (!org || !actor) return;
    const current = captureInteractionScope(app);
    try {
      const [items, visits, services, choices] = await Promise.all([
        fetchAllPages<Item>((a, b) =>
          supabase
            .from('practice_items')
            .select('*')
            .eq('org_id', org)
            .order('day')
            .order('created_at')
            .order('id')
            .range(a, b),
        ),
        fetchAllPages<Visit>((a, b) =>
          supabase
            .from('practice_visits')
            .select('*')
            .eq('org_id', org)
            .order('starts')
            .order('id')
            .range(a, b),
        ),
        readEngagements(),
        fetchAllPages<{ conference_id: string }>(
          (a, b) =>
            supabase.from('conference_attendance').select('conference_id').order('conference_id').range(a, b),
          { keyOf: (r) => r.conference_id },
        ),
      ]);
      if (current() && n === version.current) {
        setStore({ items, visits, services, attending: new Set(choices.map((c) => c.conference_id)) });
        setError(false);
      }
    } catch {
      if (current() && n === version.current) setError(true);
    }
  }
  useEffect(() => {
    void reload();
    return () => {
      version.current++;
    };
  }, [
    org,
    actor,
    app.activeCaseId,
    app.showBusinessDashboard,
    app.tab,
    app.credentialsNonce,
    app.businessData,
    app.todayStamp,
  ]);
  async function execute(fn: () => Promise<unknown>) {
    if (lock.current || !org || !actor) return false;
    const current = captureInteractionScope(app);
    if (!current()) return false;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
      if (!current()) return false;
      await reload();
      return current();
    } catch (e) {
      if (current()) {
        const msg = (e as { message?: string })?.message;
        Alert.alert(
          'Could not save',
          e instanceof Error || (e as { code?: string }).code === 'P0001'
            ? msg
            : 'Check your connection and refresh before trying again.',
        );
        void reload();
      }
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function rpc(name: string, args: Record<string, unknown>) {
    const { data, error } = await supabase.rpc(name, { ...args, p_org: org, p_actor: actor });
    if (error) throw error;
    return data;
  }
  function save(x: Edit, remove = false) {
    return execute(async () => {
      if (!isDay(x.day) || !x.title.trim() || x.title.trim().length > 240)
        throw Error('Enter a title and a valid date in YYYY-MM-DD format.');
      await rpc('save_practice_item', {
        p_item: { ...x, id: x.id || newUuid(), title: x.title.trim() },
        p_remove: remove,
      });
    });
  }
  return {
    app,
    attending: store?.attending || new Set<string>(),
    items: store?.items || [],
    visits: store?.visits || [],
    services: store?.services || [],
    busy,
    ready: !!store && !error,
    error,
    reload,
    save,
    rpc,
    execute,
    today: app.todayStamp,
  };
}
const Context = createContext<ReturnType<typeof useData> | null>(null);
export function PlannerProvider({ app, children }: { app: AppModel; children: React.ReactNode }) {
  const value = useData(app);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function usePlanner() {
  return useContext(Context)!;
}
export const s = StyleSheet.create({
  stack: { gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 },
  card: {
    padding: 16,
    borderColor: C.line,
    borderWidth: 1,
    borderRadius: 18,
    backgroundColor: C.white,
    gap: 10,
  },
  inset: { padding: 13, borderRadius: 13, backgroundColor: C.mintPale, gap: 8 },
  header: { fontSize: 21, color: C.ink, fontWeight: '800' },
  title: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: C.ink },
  label: { fontSize: 11, color: C.forest, fontWeight: '800', letterSpacing: 1 },
  body: { fontSize: 15, lineHeight: 21, color: C.inkSoft },
  hint: { fontSize: 13, lineHeight: 18, color: C.inkSoft },
  warn: { color: '#963F28', fontSize: 14, fontWeight: '600' },
  button: {
    paddingHorizontal: 13,
    minHeight: 42,
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: C.mintPale,
    maxWidth: '100%',
  },
  input: {
    borderWidth: 1,
    borderColor: C.sage,
    borderRadius: 12,
    padding: 12,
    fontSize: 16,
    color: C.ink,
    backgroundColor: C.white,
    minHeight: 44,
  },
  line: { height: 1, backgroundColor: C.line, marginVertical: 5 },
});
export function Btn({
  label,
  on,
  active,
  disabled,
  remove,
}: {
  label: string;
  on: () => unknown;
  active?: boolean;
  disabled?: boolean;
  remove?: boolean;
}) {
  const busy = useContext(Context)?.busy;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={busy || disabled}
      onPress={() => {
        void on();
      }}
      style={[s.button, active && { backgroundColor: C.forest }, (busy || disabled) && { opacity: 0.5 }]}
    >
      <Text
        style={{
          fontSize: 14,
          fontWeight: '700',
          textAlign: 'center',
          color: active ? C.white : remove ? '#963F28' : C.forest,
        }}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}
export function Field({
  label,
  value,
  set,
  hint,
  multi,
  limit,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  hint?: string;
  multi?: boolean;
  limit?: number;
}) {
  const ctx = useContext(Context);
  return (
    <View style={{ gap: 5 }}>
      <Text style={s.hint}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        editable={!ctx?.busy}
        style={[s.input, multi && { minHeight: 76, textAlignVertical: 'top' }]}
        placeholderTextColor={C.gray}
        value={value}
        multiline={multi}
        maxLength={limit ?? (multi ? 700 : 200)}
        onChangeText={set}
        placeholder={hint}
      />
    </View>
  );
}
export function Choices({
  options,
  value,
  set,
}: {
  options: string[];
  value: string;
  set: (v: string) => void;
}) {
  return (
    <View style={s.row}>
      {options.map((o) => (
        <Btn key={o} label={o} active={o === value} on={() => set(o)} />
      ))}
    </View>
  );
}
export function Remove({ item }: { item: Item }) {
  const { save } = usePlanner();
  return (
    <Btn
      label="Remove"
      remove
      on={() =>
        Alert.alert('Remove ' + item.title + '?', 'This removes the entry for your practice.', [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Remove',
            style: 'destructive',
            onPress: () => {
              void save(item, true);
            },
          },
        ])
      }
    />
  );
}
export function Retry() {
  const p = usePlanner();
  return p.error ? (
    <Btn label="Planner unavailable · retry" on={p.reload} />
  ) : (
    <Text style={s.hint}>Loading practice tools…</Text>
  );
}
