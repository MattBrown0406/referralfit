import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { benefitsNext, caseNext } from '../../lib/case-next';
import type { CaseRecord } from '../../lib/cases';
import { assessmentAlerts, currentAssessment, statusLine, type FamilyAssessment } from '../../lib/family-assessment';
import { listFamilyAssessments } from '../../lib/family-assessment-api';
import { requestProgress } from '../../lib/placement-requests';
import { vobStatusLabel } from '../../lib/insurance';
import { COLORS } from '../theme';
import type { AppModel } from '../useAppModel';
import { PlacementComparison } from './PlacementComparison';
import { AppIcon } from './AppIcon';

function useLatestIntake(id: string) {
  const [result, set] = useState<FamilyAssessment | null>();
  const [failed, fail] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++generation.current;
    try {
      const latest = currentAssessment(await listFamilyAssessments(id, 1));
      if (n !== generation.current) return;
      set(latest);
      fail(false);
    } catch {
      if (n === generation.current) fail(true);
    }
  }, [id]);
  useEffect(() => {
    void refresh();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      generation.current++;
      listener.remove();
    };
  }, [refresh]);
  useEffect(() => {
    if (result?.status !== 'sent' && result?.status !== 'started') return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, 45000);
    return () => clearInterval(timer);
  }, [result, refresh]);
  return { result, failed, refresh };
}

type Action = [label: string, run: () => void];

export function CaseNextActions({ app, record }: { app: AppModel; record: CaseRecord }) {
  const id = record.id;
  const { result: intake, failed, refresh } = useLatestIntake(id);
  const rating = app.caseAssessments.currentFor(id);
  const placement = app.casePlacements.get(id);
  const outbound = app.referrals.filter((r) => r.direction === 'Outbound' && r.caseId === id);
  const referral = placement?.referral ?? outbound.find((r) => r.admitted == null) ?? outbound[0];
  const submitted = intake?.status === 'submitted' ? intake : null;
  const request = app.placementAvailable ? placement?.request : null;
  const progress = request && request.request.status !== 'cancelled' ? requestProgress(request, new Date()) : null;
  const step = caseNext({
    status: record.status,
    intake: intake ?? null,
    assessedAt: rating?.assessedAt,
    matched: !!placement,
    comparing: !!progress?.answered,
    referred: !!referral && referral.admitted == null,
    admitted: !!placement?.admitted || outbound.some((r) => r.admitted === true),
    declined: referral?.admitted === false,
    now: Date.now(),
  });
  const open = (run: () => void) => () => {
    app.flushPendingCaseFields();
    run();
  };
  const review = open(() => app.setFamilyAssessmentCaseId(id));
  const clinical = open(() => {
    app.setLevelOfCareSeed(null);
    app.setAssessmentCaseId(id);
  });
  const schedule: Action = ['Schedule follow-up', open(() => app.openCaseNextStep(record))];
  const programs: Action = [
    'Find programs',
    open(() => {
      if (submitted && !placement) void app.findProgramsForCase(record, rating?.chosenLevel, submitted.id);
      else app.startMatchForCase(record, placement ? undefined : rating?.chosenLevel);
    }),
  ];
  const refer: Action = ['Record referral', open(() => app.openAddCaseReferral(record))];
  const actions: Action[] = [];
  let title = '';
  let detail = '';
  const reload = () => {
    void refresh();
    void app.caseAssessments.load(id);
    void app.loadCaseBenefits(id);
  };
  const checkStatus = failed || intake === undefined;
  if (step === 'ended') return null;
  const needsIntake = !['placed', 'aftercare', 'admission', 'rematch'].includes(step);
  if (checkStatus && needsIntake) {
    title = failed ? 'Could not confirm intake status' : 'Checking clinical intake…';
    actions.push(['Open family assessment', review]);
  } else {
    switch (step) {
      case 'intake':
        title = 'Start clinical intake';
        actions.push(['Send family assessment', review], ['Rate level of care manually', clinical]);
        break;
      case 'failed':
      case 'renew':
      case 'started':
      case 'waiting':
        title = {
          failed: 'Check delivery',
          renew: 'Replace the intake link',
          started: 'Assessment in progress',
          waiting: 'Waiting for the family',
        }[step];
        detail = statusLine(intake!);
        actions.push([step === 'renew' ? 'Send a new assessment' : 'View or resend link', review], schedule);
        break;
      case 'review':
        title = 'Review placement and benefits';
        detail = 'Assessment returned. Review the answers and confirm a level of care before choosing programs.';
        actions.push(['Clinical placement suggestions', review]);
        break;
      case 'programs':
        title = 'Find suitable programs';
        detail = 'Selected level of care · ' + rating?.chosenLevel;
        actions.push(programs);
        if (submitted) actions.push(['Review assessment and matches', review]);
        break;
      case 'compare':
        title = 'Compare program responses';
        actions.push(['Review responses', open(() => app.openCaseAnswers(id, placement!.request!.request.id))], refer);
        break;
      case 'match':
      case 'rematch':
        title = step === 'rematch' ? 'Revisit placement options' : 'Review the shortlist and refer';
        if (step === 'match' && request) {
          if (progress?.accepting) {
            title = 'Waiting for program responses';
            detail = progress.label;
            actions.push(['View request', open(() => app.openCaseAnswers(id, request.request.id))], schedule);
            break;
          }
          detail =
            request.request.status === 'cancelled'
              ? 'Request canceled.'
              : request.request.status === 'closed'
                ? 'Request closed.'
                : 'Response deadline passed.';
        }
        actions.push([placement ? 'Review programs' : 'Find programs', programs[1]], refer);
        break;
      case 'admission':
        title = 'Confirm admission';
        detail = 'Check the arrival plan with the program and record the outcome.';
        actions.push(
          referral && (referral.caseId === id || placement?.referral?.id === referral.id)
            ? ['Record admission outcome', open(() => app.openAdmissionOutcome(referral))]
            : ['Review program match', programs[1]],
          schedule,
        );
        break;
      case 'placed':
      case 'aftercare':
        title = step === 'placed' ? 'Plan the discharge follow-up' : 'Check aftercare progress';
        actions.push(schedule, ['Contact the family', open(() => app.openOutreachForCase(record, 'case'))]);
        break;
    }
  }
  const vobs = [...(app.vobsByCase[id] ?? [])].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  const pending = vobs.find((v) => v.status === 'pending' || v.status === 'requested');
  const carrier = app.benefitsByCase[id]?.carrier;
  const benefit = benefitsNext(
    app.benefitsLoadedFor[id] === 'remote',
    carrier,
    vobs.map((v) => v.status),
  );
  const openRequest = open(() => app.openVobRequest(record));
  const showInsurance =
    !checkStatus && ['review', 'programs', 'compare', 'match', 'rematch', 'admission'].includes(step);
  if (showInsurance) {
    if (benefit === 'load') actions.push(['Reload insurance', reload]);
    if (benefit === 'plan') actions.push(['Add insurance plan', open(() => app.openBenefitsEditor(record))]);
    if (benefit === 'answer' && pending)
      actions.push(['Record insurance answer · ' + pending.programName, open(() => app.openVobAnswer(pending))]);
    if (benefit !== 'load') actions.push([vobs.length ? 'Verify another program' : 'Verify insurance', openRequest]);
  }
  const flagged = intake && intake.status !== 'revoked' && assessmentAlerts(intake).length > 0;
  if (submitted && !flagged && !actions.some(([, run]) => run === review))
    actions.push(['View returned assessment', review]);
  return (
    <View style={s.panel}>
      <View style={s.row}>
        <Text style={s.label}>NEXT STEP</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Refresh intake and benefits"
          onPress={reload}
          style={s.refresh}
        >
          <AppIcon name="refresh" size={15} color={COLORS.forest} />
          <Text style={s.link}>Refresh</Text>
        </TouchableOpacity>
      </View>
      {flagged && (
        <TouchableOpacity accessibilityRole="button" onPress={review} style={s.warning}>
          <Text style={s.alert}>Safety or medical flag · Review assessment now</Text>
        </TouchableOpacity>
      )}
      <Text accessibilityRole="header" style={s.title}>
        {title}
      </Text>
      {failed && !needsIntake && <Text style={s.body}>Could not confirm intake status. Refresh to retry.</Text>}
      {!!detail && <Text style={s.body}>{detail}</Text>}
      {showInsurance && benefit !== 'load' && vobs.length > 0 && (
        <Text style={s.body}>
          Benefits · {(pending ?? vobs[0]).programName} · {vobStatusLabel((pending ?? vobs[0]).status)}
        </Text>
      )}
      {submitted && !failed && (
        <PlacementComparison
          key={submitted.id + app.activeUserId}
          assessment={submitted.id}
          review={review}
          refer={
            needsIntake
              ? (listing, program) => open(() => app.openAddCaseReferral(record, { listing, program }))()
              : undefined
          }
        />
      )}
      {actions.map(([label, run], index) => (
        <TouchableOpacity key={label} accessibilityRole="button" onPress={run} style={[s.action, !index && s.main]}>
          <Text style={[s.actionText, !index && s.white]}>{label}</Text>
          <AppIcon name="chevron-forward" size={16} color={index ? COLORS.forest : COLORS.white} />
        </TouchableOpacity>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  panel: {
    backgroundColor: COLORS.mintPale,
    borderColor: COLORS.mint,
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    paddingTop: 5,
    gap: 8,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { fontSize: 12, fontWeight: '800', letterSpacing: 1.4, color: COLORS.forest },
  title: { fontSize: 21, fontWeight: '700', color: COLORS.ink },
  body: { color: COLORS.inkSoft, fontSize: 14, lineHeight: 20 },
  action: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 46,
    padding: 12,
    gap: 8,
    borderRadius: 12,
    backgroundColor: COLORS.white,
  },
  main: { backgroundColor: COLORS.forest },
  actionText: { fontSize: 15, fontWeight: '700', color: COLORS.forest, flex: 1 },
  white: { color: COLORS.white },
  refresh: { flexDirection: 'row', gap: 5, alignItems: 'center', minHeight: 44 },
  link: { fontSize: 14, color: COLORS.forest, fontWeight: '600' },
  warning: { padding: 12, backgroundColor: COLORS.coralPale, borderRadius: 10 },
  alert: { color: '#8C3523', fontWeight: '700' },
});
