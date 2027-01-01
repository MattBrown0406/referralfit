import React from 'react';
import { Alert, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { effectiveDue } from '../../lib/referral-work';
import { formatMoney } from '../../data';
import { CaseRecord, isOpenCase } from '../../lib/cases';
import { annualRevenue, casesMissingPaymentDates } from '../../lib/case-revenue';
import { money, readReceipts, usePracticeRead } from '../../lib/practice-work';
import SampleBadge from '../../lib/SampleBadge';
import { caseIsSample } from '../../lib/sample-data';
import { LIST_ROWS_SHOWN, CASE_STATUS_COLORS } from '../constants';
import { relativeActivity } from '../helpers/dates';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import { EmptyState } from '../components/EmptyState';
import type { AppModel } from '../useAppModel';
import { renderRefreshControl, renderHeader, renderRefreshNotice, renderSavedCopyNotice, ShowMoreButton } from './chrome';
import { SharedWithMeSection } from '../sheets/SharedCaseSheet';

// Case list row shared by the main list and search results. The primary
// contact shown on the card comes from the workspace-wide contact list
// loaded with the cases, so it shows without opening the file. A case with
// placement work shows it on one line: "Matching" or "Referred to <program>"
// (src/lib/case-hub.ts).
// Staff see the quoted fee only, never what has been paid (docs/PRACTICE_ROLES.md).
function caseMoneyChip(record: CaseRecord, canSeeMoney: boolean): string {
  if (!canSeeMoney) return record.quotedAmount != null ? `${formatMoney(record.quotedAmount)} quoted` : 'no quote';
  return record.paidAmount > 0 ? `${formatMoney(record.paidAmount)} paid` : record.paymentStatus === 'none' ? 'no payment' : record.paymentStatus;
}

export function CaseRow(app: AppModel, { record, lastInGroup }: { record: CaseRecord; lastInGroup?: boolean }) {
  const { primaryContactByCase, casePlacements, openCase, sampleIdx, canSeeMoney } = app;
  const next = app.nextActionByCase.get(record.id);
  const placement = casePlacements.get(record.id);
  const colors = CASE_STATUS_COLORS[record.status];
  const primary = primaryContactByCase.get(record.id);
  return (
    <TouchableOpacity onPress={() => openCase(record.id)} style={[styles.caseRow, lastInGroup && { borderBottomWidth: 0 }]}>
      <View style={[styles.caseRowIcon, { backgroundColor: colors.bg }]}><AppIcon name="folder" size={17} color={colors.fg} /></View>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={styles.caseRowTitle}>{record.title}</Text>
        <SampleBadge sample={caseIsSample(record, sampleIdx)} style={styles.sampleBadgeBelow} />
        <View style={styles.caseRowMetaLine}>
          <View style={[styles.caseChip, { backgroundColor: colors.bg }]}><Text style={[styles.caseChipText, { color: colors.fg }]}>{record.status}</Text></View>
          <View style={[styles.caseChip, { backgroundColor: COLORS.mintPale }]}><Text style={[styles.caseChipText, { color: COLORS.forest }]}>{caseMoneyChip(record, canSeeMoney)}</Text></View>
        </View>
        <Text numberOfLines={1} style={styles.caseRowMeta}>
          {primary ? `${primary.name}${primary.phone ? ` · ${primary.phone}` : ''} · ` : ''}active {relativeActivity(record.updatedAt)}
        </Text>
        {isOpenCase(record) ? <Text numberOfLines={1} style={styles.caseRowPlacement}>{next ? `Next · ${effectiveDue(next)} · ${next.title}` : 'Schedule a next step'}</Text> : null}
        {placement ? <Text numberOfLines={1} style={styles.caseRowPlacement} accessibilityLabel={`Placement: ${placement.status}`}>{placement.status}</Text> : null}
      </View>
      <AppIcon name="chevron-forward" size={16} color={COLORS.gray} />
    </TouchableOpacity>
  );
}

type RevenuePeriod = 'ytd' | 'lifetime' | number;

function RevenueSummary({ app, totalRevenue, openBalance }: {
  app: AppModel;
  totalRevenue: number;
  openBalance: number;
}) {
  const { activeUserId, activeOrgIdRef, caseListSource, realCases, todayStamp, serverRefreshCount } = app;
  const [period, setPeriod] = React.useState<RevenuePeriod>('ytd');
  const current = Number(todayStamp.slice(0, 4));
  const ready = Boolean(activeUserId && activeOrgIdRef.current && caseListSource?.userId === activeUserId
    && caseListSource.source === 'remote' && !caseListSource.truncated);
  const receipts = usePracticeRead(
    async () => ready ? readReceipts() : null,
    [activeUserId, ready, realCases, serverRefreshCount, todayStamp],
    { keepWhileLoading: true },
  );
  const totals = React.useMemo(
    () => annualRevenue(realCases, receipts.data ?? [], todayStamp),
    [realCases, receipts.data, todayStamp],
  );
  const undated = React.useMemo(
    // Not while a new payment's receipt is still being read back.
    () => receipts.data && !receipts.loading ? casesMissingPaymentDates(realCases, receipts.data) : 0,
    [realCases, receipts.data, receipts.loading],
  );
  const year = typeof period === 'number' ? period : current;
  const years = [...totals.keys()].filter(y => y < current);
  if (year < current && !totals.has(year)) years.push(year);
  const choices: RevenuePeriod[] = ['ytd', ...years.sort((a, b) => b - a), 'lifetime'];
  const lifetime = period === 'lifetime';
  const unavailable = !ready || Boolean(receipts.error);
  const amount = lifetime ? formatMoney(totalRevenue)
    : unavailable ? 'Unavailable'
    : !receipts.data ? 'Loading…'
    : money(totals.get(year) ?? 0);

  return (
    <>
      <View style={styles.revenuePeriods}>
        {choices.map(choice => {
          const label = choice === 'ytd' ? `${current} YTD` : choice === 'lifetime' ? 'Lifetime' : String(choice);
          const selected = period === choice;
          return (
            <TouchableOpacity key={choice} accessibilityRole="button" accessibilityState={{ selected }}
              accessibilityLabel={choice === 'ytd' ? `${current} year-to-date revenue` : `${label} revenue`}
              style={[styles.revenuePeriod, selected && styles.revenuePeriodSelected]}
              onPress={() => setPeriod(choice)}>
              <Text style={[styles.revenuePeriodText, selected && styles.revenuePeriodTextSelected]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <View style={styles.revenueAmounts}>
        <View style={styles.caseRevenueMetric}>
          <Text style={styles.caseRevenueLabel}>{lifetime ? 'TOTAL PAID REVENUE' : 'NET REVENUE'}</Text>
          <Text accessibilityLiveRegion="polite" style={styles.caseRevenueValue} adjustsFontSizeToFit numberOfLines={1}>{amount}</Text>
        </View>
        <View style={styles.caseRevenueDivider} />
        <View style={styles.caseRevenueMetric}>
          <Text style={styles.caseRevenueLabel}>OPEN QUOTED BALANCE</Text>
          <Text style={styles.caseRevenueValue} adjustsFontSizeToFit numberOfLines={1}>{formatMoney(openBalance)}</Text>
        </View>
      </View>
      {!lifetime && (unavailable ? (
        <TouchableOpacity accessibilityRole="button" style={styles.revenueRetry}
          onPress={() => ready ? receipts.reload() : void app.pullToRefresh()}>
          <Text style={styles.revenuePeriodText}>Couldn’t load dated payments. Tap to retry.</Text>
        </TouchableOpacity>
      ) : (
        <Text style={styles.revenueNote}>Dated USD payments less refunds. Open balance covers all years.</Text>
      ))}
      {!unavailable && undated > 0 ? (
        <Text style={styles.revenueNote}>{`${undated === 1 ? '1 case has' : `${undated} cases have`} payments that do not match a dated receipt, so yearly totals may be off.${app.entitlements.entitlements.pro ? ' Review payment dates under Business.' : ''}`}</Text>
      ) : null}
    </>
  );
}

export function CasesScreen({ app }: { app: AppModel }) {
  const {
    cases, caseListSource, showClosedCases, setShowClosedCases, closedCaseLimit, setClosedCaseLimit, caseSearch, setCaseSearch, caseSearchResults,
    caseSearching, setShowBusinessDashboard, entitlements, refreshBusiness, openCase, openNewCaseForm, sampleIdx, realCases, canSeeMoney,
    sharedCaseId, setSharedCaseId,
  } = app;
  const openCases = cases.filter(isOpenCase).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const closedCases = cases.filter((item) => !isOpenCase(item)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // Money totals are the practice's own cases only: a sample case is listed
  // below with its badge, and its made-up payments are never added in.
  const totalRevenue = realCases.reduce((sum, record) => sum + record.paidAmount, 0);
  const openBalance = realCases.filter(isOpenCase).reduce((sum, record) => sum + Math.max((record.quotedAmount ?? record.paidAmount) - record.paidAmount, 0), 0);
  const searching = caseSearch.trim().length > 0;
  const resultCases = searching && caseSearchResults
    ? caseSearchResults.map((result) => cases.find((item) => item.id === result.caseId)).filter((item): item is CaseRecord => Boolean(item))
    : [];
  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" refreshControl={renderRefreshControl({ app })}>
      {renderHeader(app, 'Cases')}
      {renderRefreshNotice({ app })}
      {renderSavedCopyNotice(caseListSource, 'case list')}
      <View style={styles.directoryTitleRow}>
        <View style={styles.directoryTitleCopy}><Text style={styles.screenTitle}>Case files</Text><Text style={styles.screenSubtitle}>One family, one place — contacts, notes, documents, and the timeline.</Text></View>
        <View style={styles.caseHeaderActions}>
          {canSeeMoney ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Open business dashboard"
            style={styles.businessButton}
            onPress={() => {
              // Nothing is sold in the app: no plan names or upgrade language here.
              if (!entitlements.loadedAt) {
                Alert.alert('Business dashboard unavailable', 'Reconnect and try again to open the business dashboard.');
                return;
              }
              if (!entitlements.entitlements.pro) {
                Alert.alert('Business dashboard not enabled', 'The business dashboard is not turned on for this workspace. Contact ReferralFit if you expected to see it.');
                return;
              }
              setShowBusinessDashboard(true);
              void refreshBusiness();
            }}
          >
            <AppIcon name="bar-chart-outline" size={18} color={COLORS.forest} />
            <Text style={styles.businessButtonText}>Business</Text>
          </TouchableOpacity>
          ) : null}
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="New case" style={styles.addButton} onPress={openNewCaseForm}><AppIcon name="add" size={22} color={COLORS.white} /><Text style={styles.addButtonText}>New case</Text></TouchableOpacity>
        </View>
      </View>
      {canSeeMoney ? (
      <View style={styles.caseRevenueCard}>
        <RevenueSummary key={`${app.activeUserId}:${app.activeOrgIdRef.current}`}
          app={app} totalRevenue={totalRevenue} openBalance={openBalance} />
      </View>
      ) : null}
      <View style={styles.searchBox}>
        <AppIcon name="search" size={19} color={COLORS.gray} />
        <TextInput
          value={caseSearch}
          onChangeText={setCaseSearch}
          placeholder="Case title, contact name, or phone number"
          placeholderTextColor="#91A09B"
          style={styles.searchInput}
        />
        {caseSearch ? <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear case search" style={styles.searchClearButton} onPress={() => setCaseSearch('')}><AppIcon name="close-circle" size={18} color={COLORS.gray} /></TouchableOpacity> : null}
      </View>

      {searching ? (
        <View style={[styles.followUpCard, { marginTop: 14 }]}>
          {caseSearching ? <Text style={styles.caseSearchHint}>Searching…</Text> : null}
          {!caseSearching && resultCases.length === 0 ? (
            <Text style={styles.caseSearchHint}>No cases match "{caseSearch.trim()}". Phone search matches on the last digits, so a local number still finds a +1 contact.</Text>
          ) : null}
          {resultCases.map((record, index) => (
            <TouchableOpacity key={record.id} onPress={() => openCase(record.id)} style={[styles.caseRow, index === resultCases.length - 1 && { borderBottomWidth: 0 }]}>
              <View style={[styles.caseRowIcon, { backgroundColor: CASE_STATUS_COLORS[record.status].bg }]}><AppIcon name="folder" size={17} color={CASE_STATUS_COLORS[record.status].fg} /></View>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={styles.caseRowTitle}>{record.title}</Text>
                <SampleBadge sample={caseIsSample(record, sampleIdx)} style={styles.sampleBadgeBelow} />
                <Text numberOfLines={1} style={styles.caseRowMeta}>{record.status} · last activity {relativeActivity(record.updatedAt)}</Text>
              </View>
              <AppIcon name="chevron-forward" size={16} color={COLORS.gray} />
            </TouchableOpacity>
          ))}
        </View>
      ) : (
        <>
          <Text style={styles.directoryCount}>{openCases.length} OPEN {openCases.length === 1 ? 'CASE' : 'CASES'}</Text>
          {openCases.length ? (
            <View style={styles.followUpCard}>
              {openCases.map((record, index) => <React.Fragment key={record.id}>{CaseRow(app, { record, lastInGroup: index === openCases.length - 1 })}</React.Fragment>)}
            </View>
          ) : (
            <EmptyState icon="folder-open-outline" action={{label:'Create first case',onPress:openNewCaseForm}} title="No cases yet"  body="A case file keeps one family's contacts, notes, documents, and timeline in a single place. Start one from the first call." />
          )}
          {/* Cases other practices shared with this one (docs/CASE_TEAMS.md). Nothing shows when there are none. */}
          <SharedWithMeSection openCaseId={sharedCaseId} onOpen={setSharedCaseId} refreshKey={app.serverRefreshCount} />
          {closedCases.length ? (
            <View style={{ marginTop: 18 }}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${showClosedCases ? 'Collapse' : 'Expand'} closed cases`} accessibilityState={{ expanded: showClosedCases }} style={styles.closedToggle} onPress={() => setShowClosedCases((current) => !current)}>
                <AppIcon name={showClosedCases ? 'chevron-down' : 'chevron-forward'} size={16} color={COLORS.gray} />
                <Text style={styles.closedToggleText}>Closed ({closedCases.length})</Text>
              </TouchableOpacity>
              {showClosedCases ? (
                <>
                  <View style={styles.followUpCard}>
                    {closedCases.slice(0, closedCaseLimit).map((record, index, shown) => <React.Fragment key={record.id}>{CaseRow(app, { record, lastInGroup: index === shown.length - 1 })}</React.Fragment>)}
                  </View>
                  {closedCases.length > closedCaseLimit ? ShowMoreButton(closedCases.length - closedCaseLimit, 'closed cases', () => setClosedCaseLimit((limit) => limit + LIST_ROWS_SHOWN)) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}
