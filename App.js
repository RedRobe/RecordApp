import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  SectionList,
  Alert,
  Platform,
  ScrollView,
  KeyboardAvoidingView,
  Modal,
  LogBox,
  Animated,
  Dimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';

// 화면 하단에 뜨는 "OPEN DEBUGGER TO VIEW WARNINGS" 배너는 개발 모드에서만
// 나타나는 알림용 배너로, 앱 동작에는 영향이 없습니다.
// 단, 전체를 다 숨기면(ignoreAllLogs) 실제로 문제가 되는 경고나 에러까지 함께
// 묻혀버려서 나중에 디버깅이 어려워지므로, 알려진 노이즈성 로그만 선택적으로 숨깁니다.
// 새로운 노이즈성 경고가 생기면 여기에 패턴을 추가해서 대응하세요.
LogBox.ignoreLogs([
  'new NativeEventEmitter', // 일부 네이티브 모듈에서 발생하는 알려진 무해한 경고
]);

// 예전 버전(작품 구분이 없던 시절)에 쓰던 저장 키들 — 최초 실행 시 마이그레이션 용도로만 사용
const LEGACY_STORAGE_KEY = '@record_app_records';
const LEGACY_BACKUP_KEY = '@record_app_records_corrupted_backup';
const LEGACY_LAST_ENTRY_DATE_KEY = '@record_app_last_entry_date';
const LEGACY_LAST_SEARCH_DATE_KEY = '@record_app_last_search_date';

// 작품(소설) 목록 자체를 저장하는 키
const WORKS_KEY = '@record_app_works';
// 마지막으로 보고 있던 작품 id를 기억해서, 앱을 다시 켜도 이어서 그 작품을 보여줌
const CURRENT_WORK_KEY = '@record_app_current_work';

// 작품마다 완전히 독립된 저장 공간을 쓰도록 키에 작품 id를 포함시킨다.
// 이렇게 하면 작품이 늘어나도 "지금 보고 있는 작품의 기록"만 불러오고 저장하면 되므로,
// 전체 작품을 합쳐 기록이 아주 많아져도 한 작품 화면은 가볍게 유지된다.
const recordsKeyFor = (workId) => `@record_app_records:${workId}`;
const backupKeyFor = (workId) => `@record_app_records_corrupted_backup:${workId}`;
const lastEntryDateKeyFor = (workId) => `@record_app_last_entry_date:${workId}`;
const lastSearchDateKeyFor = (workId) => `@record_app_last_search_date:${workId}`;
// 시작/종료 시간도 날짜와 마찬가지로 "마지막에 쓴 값"을 다음 기록에도 그대로 유지해야 하므로
// 작품별로 저장해둔다. (기존에는 화면 state로만 남아있어서 앱을 재시작하면 사라졌음)
const lastStartTimeKeyFor = (workId) => `@record_app_last_start_time:${workId}`;
const lastEndTimeKeyFor = (workId) => `@record_app_last_end_time:${workId}`;
// 지난 기록 카드를 펼쳐서 본 적이 있는 기록 id 목록. 카드 내용은 기본은 접힌 상태로
// 보여주다가, 한 번 펼치면 그 상태를 기억해서 다음에 목록을 열어도 계속 펼쳐진 채로 보여준다.
const expandedCardsKeyFor = (workId) => `@record_app_expanded_cards:${workId}`;
// 지난 기록 카드의 "시간 열림" 상태(카드 위 시간 배지를 펼쳐봤는지 여부)도 펼침 상태와
// 같은 방식으로 작품별로 저장해서, 앱을 다시 켜도 마지막에 열어봤던 카드의 시간이
// 그대로 열린 채로 보이게 한다.
const timeOpenCardsKeyFor = (workId) => `@record_app_time_open_cards:${workId}`;

function makeWorkId() {
  return `work-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const WEATHER_OPTIONS = [
  { key: 'sunny', emoji: '☀️', label: '맑음' },
  { key: 'partly', emoji: '⛅', label: '구름조금' },
  { key: 'cloudy', emoji: '☁️', label: '흐림' },
  { key: 'rainy', emoji: '🌧️', label: '비' },
  { key: 'sunshower', emoji: '🌦️', label: '여우비' },
  { key: 'snowy', emoji: '❄️', label: '눈' },
  { key: 'foggy', emoji: '🌫️', label: '안개' },
  { key: 'windy', emoji: '💨', label: '바람' },
  { key: 'thunder', emoji: '⛈️', label: '천둥번개' },
  { key: 'night', emoji: '🌙', label: '밤' },
];

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// 지난 기록 목록을 보여주는 사이드 모달(드로어)의 폭. 화면 전체를 차지하게 한다.
const { width: SCREEN_WIDTH } = Dimensions.get('window');
const LIST_DRAWER_WIDTH = SCREEN_WIDTH;

function pad(n) {
  return n.toString().padStart(2, '0');
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 'yyyy-mm-dd' 문자열을 로컬 타임존 기준 Date로 변환. 형식이 틀리면 null 반환
function parseDateKey(str) {
  if (typeof str !== 'string') return null;
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  const parsed = new Date(y, mo - 1, d);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function formatDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} (${WEEKDAYS[date.getDay()]})`;
}

// 시/분만 'HH:MM'(24시간제) 문자열로 저장 — 날짜와 달리 시간은 매번 "지금 이 순간"을
// 기준으로 다시 조합해서 쓰므로 날짜 정보 없이 시/분만 남겨두면 충분하다.
function formatTimeKey(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 'HH:MM' 문자열을 읽어서 기준 날짜(base)에 시/분만 적용한 새 Date를 만든다. 형식이 틀리면 null 반환
function parseTimeKey(str, base) {
  if (typeof str !== 'string') return null;
  const m = str.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours > 23 || minutes > 59) return null;
  const next = new Date(base);
  next.setHours(hours, minutes, 0, 0);
  return next;
}

function formatTime(date) {
  const hours = date.getHours();
  const period = hours < 12 ? '오전' : '오후';
  let hour12 = hours % 12;
  if (hour12 === 0) hour12 = 12;
  return `${period} ${pad(hour12)}:${pad(date.getMinutes())}`;
}

// 오전/오후 여부 확인 및 전환 (시/분은 그대로 두고 오전<->오후만 전환)
function isPM(date) {
  return date.getHours() >= 12;
}

function withPeriod(date, pm) {
  const next = new Date(date);
  let hour = next.getHours() % 12;
  if (pm) hour += 12;
  next.setHours(hour);
  return next;
}

// 목록에 저장된 날짜 문자열에 요일이 없으면(예전에 저장된 기록) 계산해서 붙여줌
function getDisplayDate(dateStr) {
  if (!dateStr) return dateStr;
  if (dateStr.includes('(')) return dateStr; // 이미 요일이 포함되어 있음
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const weekday = WEEKDAYS[new Date(y, m - 1, d).getDay()];
  return `${dateStr} (${weekday})`;
}

// 오늘/어제/그제처럼 최근 날짜는 상대적인 라벨을 붙여줘서 섹션 헤더만 봐도
// "아, 이게 최근 기록이구나"를 바로 알 수 있게 함. 그보다 오래된 날짜는 null.
function getRelativeDayLabel(dateStr) {
  const target = parseDateKey(dateStr);
  if (!target) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86400000);
  if (diffDays === 0) return '오늘';
  if (diffDays === 1) return '어제';
  if (diffDays === 2) return '그제';
  return null;
}

// yyyy-mm-dd로 시작하는 문자열에서 월 키(yyyy-mm)를 뽑아냄 (신규/예전 레코드 공통 대응)
function getMonthKey(item) {
  if (item.monthKey) return item.monthKey;
  const raw = item.date || item.dateDisplay || '';
  const m = raw.match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : '기타';
}

// yyyy-mm-dd 형태의 날짜 키를 뽑아냄 (신규/예전 레코드 공통 대응) - 날짜 검색에 사용
function getDateKey(item) {
  if (item.date) return item.date;
  const raw = item.dateDisplay || '';
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function formatMonthLabel(key) {
  const m = key.match(/^(\d{4})-(\d{2})$/);
  if (!m) return key;
  return `${m[1]}년 ${Number(m[2])}월`;
}

// 'startTime'/'endTime'에 저장된 표시용 문자열("오후 11:30")에서 24시간제 시/분을 뽑아낸다.
// 형식이 다르면(알 수 없는 데이터) null 반환.
function parsePeriodTimeString(timeStr) {
  const match = (timeStr || '').match(/(오전|오후)\s*(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const isPm = match[1] === '오후';
  let hour = Number(match[2]) % 12;
  if (isPm) hour += 12;
  return { hour, minute: Number(match[3]) };
}

// 정렬 기준 시각(ms). 신규 레코드는 저장할 때 정확한 sortKey를 함께 저장해두지만,
// sortKey가 없는 예전 기록(이 필드가 생기기 전 버전에서 만들어졌거나 가져오기 등으로
// 들어온 기록)은 createdAt(앱에 "입력한/저장한" 시각)으로 대체하면 안 된다 — 그건
// 실제 기록 시각과 무관해서, 예를 들어 "오후 11:30" 기록을 "오후 12:30" 기록보다
// 나중에 입력했다면 실제로는 더 늦은 시각인데도 목록에서 먼저(더 이전 것처럼) 나오는
// 문제가 생긴다. 그래서 sortKey가 없으면 date + startTime으로 실제 시각을 다시 계산한다.
function getSortKey(item) {
  if (typeof item.sortKey === 'number') return item.sortKey;

  const dateParsed = parseDateKey(getDateKey(item));
  if (dateParsed) {
    const parsedTime = parsePeriodTimeString(item.startTime);
    const hour = parsedTime ? parsedTime.hour : typeof item.startHour === 'number' ? item.startHour : null;
    const minute = parsedTime ? parsedTime.minute : 0;
    if (hour !== null) dateParsed.setHours(hour, minute, 0, 0);
    return dateParsed.getTime();
  }
  if (typeof item.createdAt === 'number') return item.createdAt;
  return 0;
}

const CALENDAR_WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'];

// 월요일 시작 기준으로 해당 월의 달력 칸을 만들어줌.
// 이전/다음 달의 날짜도 채워 넣어 grid가 항상 7의 배수가 되게 함.
function getMonthGrid(year, month) {
  const firstDayOfMonth = new Date(year, month, 1);
  const leadingOffset = (firstDayOfMonth.getDay() + 6) % 7; // 월=0 ... 일=6
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const cells = [];
  for (let i = leadingOffset - 1; i >= 0; i--) {
    cells.push({ year, month: month - 1, day: daysInPrevMonth - i, current: false });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ year, month, day: d, current: true });
  }
  let nextDay = 1;
  while (cells.length % 7 !== 0) {
    cells.push({ year, month: month + 1, day: nextDay++, current: false });
  }
  return cells;
}

// 연도를 ‹‹ / ›› 버튼으로 바로 넘길 수 있는 자체 달력.
// 요일 머리글은 월화수목금토일 순서로 표기.
function CalendarPicker({ value, onChange, markedDates, onViewChange }) {
  const [viewYear, setViewYear] = useState(value.getFullYear());
  const [viewMonth, setViewMonth] = useState(value.getMonth());
  const [yearInputMode, setYearInputMode] = useState(false);
  const [yearInputText, setYearInputText] = useState('');

  const grid = useMemo(() => getMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  // 날짜를 직접 고르지 않고 월/연도만 넘겨봐도, 지금 보고 있는 월을 부모가 알 수 있게 알려줌
  useEffect(() => {
    onViewChange?.(viewYear, viewMonth);
  }, [viewYear, viewMonth]);

  const changeMonth = (delta) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const changeYear = (delta) => setViewYear((y) => y + delta);

  const openYearInput = () => {
    setYearInputText(String(viewYear));
    setYearInputMode(true);
  };

  const confirmYearInput = () => {
    const parsed = parseInt(yearInputText, 10);
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 9999) {
      setViewYear(parsed);
    }
    setYearInputMode(false);
  };

  const isSelected = (cell) =>
    cell.current &&
    value.getFullYear() === viewYear &&
    value.getMonth() === viewMonth &&
    value.getDate() === cell.day;

  const isToday = (cell) => {
    const today = new Date();
    return (
      cell.current &&
      today.getFullYear() === viewYear &&
      today.getMonth() === viewMonth &&
      today.getDate() === cell.day
    );
  };

  const hasRecord = (cell) => {
    if (!markedDates) return false;
    const key = formatDateKey(new Date(cell.year, cell.month, cell.day));
    return markedDates.has(key);
  };

  return (
    <View style={styles.calendarWrap}>
      <View style={styles.calendarHeader}>
        <TouchableOpacity onPress={() => changeYear(-1)} style={styles.calendarNavButton}>
          <Text style={styles.calendarNavText}>‹‹</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => changeMonth(-1)} style={styles.calendarNavButton}>
          <Text style={styles.calendarNavText}>‹</Text>
        </TouchableOpacity>
        {yearInputMode ? (
          <View style={styles.calendarYearInputRow}>
            <TextInput
              style={styles.calendarYearInput}
              value={yearInputText}
              onChangeText={(t) => setYearInputText(t.replace(/[^0-9]/g, '').slice(0, 4))}
              keyboardType="number-pad"
              autoFocus
              maxLength={4}
              onSubmitEditing={confirmYearInput}
              placeholder="연도"
            />
            <TouchableOpacity onPress={confirmYearInput} style={styles.calendarYearGoButton}>
              <Text style={styles.calendarYearGoButtonText}>이동</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity onPress={openYearInput}>
            <Text style={styles.calendarHeaderText}>
              {viewYear}년 {viewMonth + 1}월
            </Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity onPress={() => changeMonth(1)} style={styles.calendarNavButton}>
          <Text style={styles.calendarNavText}>›</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => changeYear(1)} style={styles.calendarNavButton}>
          <Text style={styles.calendarNavText}>››</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.calendarWeekRow}>
        {CALENDAR_WEEKDAYS.map((w, i) => (
          <Text
            key={w}
            style={[
              styles.calendarWeekDayText,
              i === 5 && styles.calendarSatText,
              i === 6 && styles.calendarSunText,
            ]}
          >
            {w}
          </Text>
        ))}
      </View>

      <View style={styles.calendarGrid}>
        {grid.map((cell, idx) => {
          const selected = isSelected(cell);
          const today = isToday(cell);
          const marked = hasRecord(cell);
          const weekdayIndex = idx % 7;
          return (
            <TouchableOpacity
              key={idx}
              style={styles.calendarCell}
              onPress={() => onChange(new Date(cell.year, cell.month, cell.day))}
            >
              <View style={[styles.calendarDayCircle, selected && styles.calendarDayCircleSelected]}>
                <Text
                  style={[
                    styles.calendarDayText,
                    !cell.current && styles.calendarDayTextMuted,
                    weekdayIndex === 5 && !selected && styles.calendarSatText,
                    weekdayIndex === 6 && !selected && styles.calendarSunText,
                    selected && styles.calendarDayTextSelected,
                    today && !selected && styles.calendarDayTextToday,
                  ]}
                >
                  {cell.day}
                </Text>
              </View>
              {marked && (
                <View
                  style={[
                    styles.calendarDot,
                    !cell.current && styles.calendarDotMuted,
                    selected && styles.calendarDotSelected,
                  ]}
                />
              )}
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

// 시/분을 직접 숫자로 입력하는 시간 선택기. 오전/오후는 바깥의 periodRow에서 제어.
// 완료 버튼 탭 시 blur 타이밍에 기대지 않도록, 입력하는 즉시 값을 반영한다.
function TimePicker({ value, onChange }) {
  const pm = isPM(value);
  let hour12 = value.getHours() % 12;
  if (hour12 === 0) hour12 = 12;
  const minute = value.getMinutes();

  const [hourText, setHourText] = useState(String(hour12));
  const [minuteText, setMinuteText] = useState(pad(minute));

  // 우리가 직접 타이핑해서 발생시킨 onChange가 되돌아왔을 때는 입력 중인 텍스트를
  // 다시 덮어쓰지 않기 위한 플래그. (예: 분을 "45"로 치려고 "4"만 쳤는데, 그 즉시
  // onChange -> 부모 state 갱신 -> 이 컴포넌트 재렌더 -> 아래 useEffect가 "04"로
  // 되돌려버리면, 이어서 "5"를 쳐도 slice(0,2) 때문에 뒤에 붙는 "5"가 잘려나가
  // 두 자리 숫자를 아예 입력할 수 없게 된다. 오전/오후 전환이나 수정 화면 진입처럼
  // "내가 타이핑한 게 아닌" 외부 변경에서만 텍스트를 동기화하도록 구분한다.)
  const skipNextSyncRef = useRef(false);
  // 시(hour) 입력창 — 피커가 열리자마자 여기로 포커스를 자동으로 옮기기 위한 참조
  const hourInputRef = useRef(null);
  // 시(hour) 두 자리를 다 입력했을 때 분(minute) 입력창으로 자동으로 넘어가기 위한 참조
  const minuteInputRef = useRef(null);

  // 피커가 열릴 때(=이 컴포넌트가 마운트될 때) 시간 버튼을 한 번 더 눌러 입력창을
  // 직접 탭하지 않아도, 바로 이어서 숫자를 입력할 수 있도록 시(hour) 입력창에
  // 자동으로 포커스를 준다. selectTextOnFocus 덕분에 기존 값이 선택된 채로 열려서
  // 숫자를 치면 바로 덮어써진다.
  useEffect(() => {
    const timer = setTimeout(() => hourInputRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);

  // 오전/오후 전환이나 외부에서 값이 바뀌었을 때 입력창 텍스트도 함께 동기화
  useEffect(() => {
    if (skipNextSyncRef.current) {
      skipNextSyncRef.current = false;
      return;
    }
    setHourText(String(hour12));
    setMinuteText(pad(minute));
  }, [hour12, minute]);

  const handleHourChange = (raw) => {
    const text = raw.replace(/[^0-9]/g, '').slice(0, 2);
    if (text === '') {
      setHourText('');
      return;
    }
    const h = Math.min(Math.max(parseInt(text, 10), 1), 12);
    // 두 자리를 다 입력한 시점부터는(예: "13"→12로 클램프) 화면에도 실제 반영되는
    // 값을 보여줘서 입력창 표시와 실제 저장값이 어긋나지 않게 한다.
    setHourText(text.length === 2 ? String(h) : text);
    const next = new Date(value);
    let hh = h % 12;
    if (pm) hh += 12;
    next.setHours(hh);
    skipNextSyncRef.current = true;
    onChange(next);
    // 시(hour)를 두 자리 다 입력했으면 자동으로 분(minute) 입력창으로 넘어간다
    if (text.length === 2) {
      minuteInputRef.current?.focus();
    }
  };

  const handleMinuteChange = (raw) => {
    const text = raw.replace(/[^0-9]/g, '').slice(0, 2);
    if (text === '') {
      setMinuteText('');
      return;
    }
    const m = Math.min(Math.max(parseInt(text, 10), 0), 59);
    // 시와 동일한 이유로, 두 자리를 다 입력했으면 클램프된 실제 값을 화면에 보여준다.
    setMinuteText(text.length === 2 ? pad(m) : text);
    const next = new Date(value);
    next.setMinutes(m);
    skipNextSyncRef.current = true;
    onChange(next);
  };

  // 입력을 비운 채로 포커스를 벗어나면 원래 값으로 되돌려 표기를 정리
  const handleHourBlur = () => {
    setHourText(hourText === '' ? String(hour12) : String(Math.min(Math.max(parseInt(hourText, 10) || hour12, 1), 12)));
  };

  const handleMinuteBlur = () => {
    setMinuteText(minuteText === '' ? pad(minute) : pad(Math.min(Math.max(parseInt(minuteText, 10) || minute, 0), 59)));
  };

  return (
    <View style={styles.timeWrap}>
      <View style={styles.timeInputRow}>
        <TextInput
          ref={hourInputRef}
          style={styles.timeTextInput}
          value={hourText}
          onChangeText={handleHourChange}
          onBlur={handleHourBlur}
          keyboardType="number-pad"
          maxLength={2}
          selectTextOnFocus
        />
        <Text style={styles.timeColon}>:</Text>
        <TextInput
          ref={minuteInputRef}
          style={styles.timeTextInput}
          value={minuteText}
          onChangeText={handleMinuteChange}
          onBlur={handleMinuteBlur}
          keyboardType="number-pad"
          maxLength={2}
          selectTextOnFocus
        />
      </View>
    </View>
  );
}

// 기록 카드 하나. 시간은 평소엔 완전히 숨겨져 있다가(카드 위에 아무것도 얹히지 않도록)
// 헤더 안의 작은 시계 아이콘을 탭하면, 카드 바로 위에 분리된 탭 형태로 펼쳐져서 보여줌.
// 펼침(isExpanded)과 마찬가지로 시간 열림(isTimeOpen)도 부모가 카드 id 단위로 관리하고
// 저장소에 저장해서, 어떤 카드를 열어봤는지 앱을 다시 켜도 그대로 유지되게 한다.
const RecordCard = React.memo(function RecordCard({ item, isSelected, isEditing, isExpanded, isTimeOpen, selectMode, weatherIcon, onToggleSelect, onRequestEdit, onToggleExpand, onToggleTime }) {
  return (
    <View style={styles.cardWrap}>
      {isTimeOpen && (
        <View style={styles.cardTimeBadge}>
          <Text style={styles.cardTimeBadgeText}>
            {item.startTime} ~ {item.endTime}
          </Text>
        </View>
      )}
      <TouchableOpacity
        activeOpacity={0.7}
        onPress={() => {
          if (selectMode) onToggleSelect(item.id);
          else onToggleExpand(item.id);
        }}
        onLongPress={() => {
          if (!selectMode) onRequestEdit(item);
        }}
        style={[styles.card, isEditing && styles.cardEditing, isSelected && styles.cardSelected]}
      >
        <View style={styles.cardHeader}>
          {selectMode && (
            <View style={[styles.selectCircle, isSelected && styles.selectCircleChecked]}>
              {isSelected && <Text style={styles.selectCircleCheck}>✓</Text>}
            </View>
          )}
          <Text style={styles.cardPlace} numberOfLines={2}>
            {item.place || '장소 미입력'}
          </Text>
          <TouchableOpacity
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            onPress={() => onToggleTime(item.id)}
          >
            <Text style={styles.cardTimeToggle}>🕒</Text>
          </TouchableOpacity>
          <Text style={styles.cardWeather}>{weatherIcon}</Text>
          {/* 평소엔 장소/시간/날씨만 보이다가, 카드를 탭하면 내용이 펼쳐진다는 걸
              은근하게 알려주는 작은 화살표. 펼침 상태에 따라 방향만 바뀐다. */}
          <Text style={styles.cardExpandChevron}>{isExpanded ? '⌃' : '⌄'}</Text>
        </View>
        {isExpanded && <Text style={styles.cardContent}>{item.content}</Text>}
      </TouchableOpacity>
    </View>
  );
});

// 지난 기록 목록(사이드 드로어) 전체를 별도 컴포넌트로 분리.
// 메인 화면에서 장소/내용을 타이핑할 때마다 App 전체가 리렌더되는데, 이 드로어는
// 그 입력값과 무관하므로 React.memo로 감싸서 관련 props(선택 상태, 필터, 기록 목록 등)가
// 실제로 바뀔 때만 다시 렌더링되게 한다. 기록이 많을수록(SectionList) 이 분리의 체감 효과가 크다.
const ListDrawer = React.memo(function ListDrawer({
  drawerMounted,
  closeListDrawer,
  drawerAnim,
  loaded,
  sections,
  renderItem,
  renderSectionHeader,
  recordsCount,
  dateFilter,
  selectedMonth,
  displayedRecordsCount,
  selectMode,
  selectedIds,
  toggleSelectMode,
  allTimesOpen,
  toggleAllTimesOpen,
  handleDeleteSelected,
  showDateFilterPicker,
  setShowDateFilterPicker,
  dateFilterPickerValue,
  setDateFilterPickerValue,
  recordDateSet,
  setDateFilter,
  setSelectedMonth,
  dateFilterViewRef,
  listFilterLabel,
  setShowMonthPicker,
}) {
  // 기기별 실제 상태바/노치 높이를 받아와서 헤더 위 여백을 정확히 맞춘다.
  // (SDK 57부터 android edge-to-edge가 기본 적용되면서 고정 padding 값이 기기마다 안 맞았음)
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={drawerMounted} transparent animationType="none" onRequestClose={closeListDrawer}>
      <View style={styles.drawerOverlayWrap}>
        <TouchableOpacity style={styles.drawerBackdrop} activeOpacity={1} onPress={closeListDrawer} />
        <Animated.View
          style={[
            styles.drawerPanel,
            {
              width: LIST_DRAWER_WIDTH,
              transform: [
                {
                  translateX: drawerAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [LIST_DRAWER_WIDTH, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <View style={[styles.drawerHeaderBar, { paddingTop: insets.top + 12 }]}>
            <Text style={styles.drawerTitle}>지난 기록</Text>
            <TouchableOpacity onPress={closeListDrawer} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={styles.drawerCloseText}>닫기</Text>
            </TouchableOpacity>
          </View>

          <SectionList
            style={styles.flex}
            contentContainerStyle={styles.listContent}
            sections={loaded ? sections : []}
            keyExtractor={(item, index) =>
              item?.id ?? `no-id-${getDateKey(item) || 'unknown'}-${index}`
            }
            renderItem={renderItem}
            renderSectionHeader={renderSectionHeader}
            stickySectionHeadersEnabled
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            // 기록이 수백~수천 개로 늘어나도 화면에 보이는 부분만 렌더링하도록 최적화
            initialNumToRender={20}
            maxToRenderPerBatch={20}
            updateCellsBatchingPeriod={50}
            windowSize={21}
            removeClippedSubviews={Platform.OS === 'android'}
            ListEmptyComponent={
              loaded ? (
                <Text style={styles.emptyText}>
                  {recordsCount === 0
                    ? '아직 기록이 없어요.'
                    : dateFilter
                    ? '해당 날짜에는 기록이 없어요.'
                    : '해당 월에는 기록이 없어요.'}
                </Text>
              ) : null
            }
            ListHeaderComponent={
              <View style={styles.drawerListHeader}>
                <View style={styles.drawerTabRow}>
                  <TouchableOpacity
                    style={[
                      styles.drawerTabButton,
                      !dateFilter && selectedMonth === 'all' && styles.drawerTabButtonActive,
                    ]}
                    onPress={() => {
                      setDateFilter(null);
                      setSelectedMonth('all');
                      setShowDateFilterPicker(false);
                    }}
                  >
                    <Text
                      style={[
                        styles.drawerTabButtonText,
                        !dateFilter && selectedMonth === 'all' && styles.drawerTabButtonTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      전체 ({recordsCount})
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.drawerTabButton, !!dateFilter && styles.drawerTabButtonActive]}
                    onPress={() => setShowDateFilterPicker((v) => !v)}
                  >
                    <Text
                      style={[styles.drawerTabButtonText, !!dateFilter && styles.drawerTabButtonTextActive]}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {dateFilter ? getDisplayDate(dateFilter) : '날짜 선택 ▾'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.monthFilterButton}
                    onPress={() => setShowMonthPicker(true)}
                  >
                    <Text style={styles.monthFilterButtonText} numberOfLines={1} ellipsizeMode="tail">
                      {selectedMonth === 'all' ? '월별' : `${formatMonthLabel(selectedMonth)} ▾`}
                    </Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.selectModeRow}>
                  <Text style={styles.drawerSummaryText} numberOfLines={1}>
                    {listFilterLabel} · {displayedRecordsCount}건
                  </Text>
                  {/* 시간/선택 버튼을 하나의 그룹으로 묶어서, 줄의 justifyContent:
                      space-between이 "자식 3개를 줄 전체에 고르게 벌려놓는" 게 아니라
                      "요약 텍스트 vs 버튼 그룹" 2개만 좌우로 밀어내게 한다. 이렇게 해야
                      두 버튼이 항상 서로 붙어 있고, 요약 텍스트 길이와 무관하게 그 사이
                      간격이 벌어지지 않는다. */}
                  <View style={styles.selectButtonGroup}>
                    <TouchableOpacity
                      style={[styles.timeToggleButton, allTimesOpen && styles.selectModeButtonActive]}
                      onPress={toggleAllTimesOpen}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Text
                        style={[
                          styles.selectModeButtonText,
                          allTimesOpen && styles.selectModeButtonTextActive,
                        ]}
                      >
                        시간
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.selectModeButton, selectMode && styles.selectModeButtonActive]}
                      onPress={toggleSelectMode}
                    >
                      <Text
                        style={[
                          styles.selectModeButtonText,
                          selectMode && styles.selectModeButtonTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {selectMode ? '취소' : '선택'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {selectMode && (
                  <View style={styles.selectBar}>
                    <Text style={styles.selectCountText}>{selectedIds.size}개 선택됨</Text>
                    <TouchableOpacity
                      onPress={handleDeleteSelected}
                      disabled={selectedIds.size === 0}
                      style={[
                        styles.selectDeleteButton,
                        selectedIds.size === 0 && styles.selectDeleteButtonDisabled,
                      ]}
                    >
                      <Text style={styles.selectDeleteButtonText}>삭제</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {showDateFilterPicker && (
                  <View style={styles.inlinePickerWrap}>
                    <CalendarPicker
                      value={dateFilterPickerValue}
                      markedDates={recordDateSet}
                      onChange={(selected) => {
                        setDateFilterPickerValue(selected);
                        const key = `${selected.getFullYear()}-${pad(selected.getMonth() + 1)}-${pad(
                          selected.getDate()
                        )}`;
                        setDateFilter(key);
                        setSelectedMonth('all');
                        // 날짜를 고르는 순간 화면이 맨 위로 튀어버리면(달력 자체가 화면 밖으로
                        // 밀려나며) 방해가 되므로, 별도 스크롤 없이 선택한 상태만 반영한다.
                      }}
                      onViewChange={(year, month) => {
                        dateFilterViewRef.current = { year, month };
                      }}
                    />
                    <TouchableOpacity
                      style={styles.inlinePickerDoneButton}
                      onPress={() => {
                        setShowDateFilterPicker(false);
                        // 날짜는 안 골랐어도 월만 넘겨봤다면, 그 월을 기억해뒀다가
                        // 다음에 열었을 때도 같은 월이 보이게 함
                        const { year, month } = dateFilterViewRef.current;
                        setDateFilterPickerValue((prev) => {
                          if (prev.getFullYear() === year && prev.getMonth() === month) return prev;
                          const daysInMonth = new Date(year, month + 1, 0).getDate();
                          const day = Math.min(prev.getDate(), daysInMonth);
                          return new Date(year, month, day);
                        });
                      }}
                    >
                      <Text style={styles.inlinePickerDoneText}>완료</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            }
          />
        </Animated.View>
      </View>
    </Modal>
  );
});

function App() {
  // 기기별 실제 상태바/노치 높이를 받아와서 헤더 위 여백을 정확히 맞춘다.
  const insets = useSafeAreaInsets();
  // 작품(소설) 목록과 현재 보고 있는 작품. worksLoaded 전까지는 어떤 작품의
  // 기록도 함부로 렌더링하지 않는다(다른 작품 기록이 잠깐 섞여 보이는 것을 방지).
  const [works, setWorks] = useState([]);
  const [currentWorkId, setCurrentWorkId] = useState(null);
  const [worksLoaded, setWorksLoaded] = useState(false);
  const [workSwitcherVisible, setWorkSwitcherVisible] = useState(false);
  // 작품 추가/이름수정 공용 모달. { mode: 'create' | 'rename', workId?, text }
  const [workNameModal, setWorkNameModal] = useState(null);

  const [records, setRecords] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const [date, setDate] = useState(new Date());
  const [startTime, setStartTime] = useState(new Date());
  const [endTime, setEndTime] = useState(new Date());
  const [weather, setWeather] = useState('sunny');
  const [place, setPlace] = useState('');
  const [content, setContent] = useState('');

  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showStartPicker, setShowStartPicker] = useState(false);
  const [showEndPicker, setShowEndPicker] = useState(false);

  const [selectedMonth, setSelectedMonth] = useState('all');
  const [showMonthPicker, setShowMonthPicker] = useState(false);

  // 특정 날짜로 바로 찾기 (기록이 많아질 때 스크롤 대신 사용)
  const [dateFilter, setDateFilter] = useState(null); // 'yyyy-mm-dd' | null
  const [showDateFilterPicker, setShowDateFilterPicker] = useState(false);
  const [dateFilterPickerValue, setDateFilterPickerValue] = useState(new Date());
  // 날짜를 직접 탭하지 않고 월만 넘겨본 뒤 완료를 눌러도, 마지막으로 보던 월을 기억해두기 위한 값
  const dateFilterViewRef = useRef({
    year: dateFilterPickerValue.getFullYear(),
    month: dateFilterPickerValue.getMonth(),
  });

  // 기록 작성용 달력도 마찬가지로, 날짜를 직접 탭하지 않고 월만 넘겨본 뒤 완료를 누르면
  // 그 월의 1일로 기본 설정해주기 위해 마지막으로 보던 월을 기억해둔다.
  const entryDateViewRef = useRef({ year: date.getFullYear(), month: date.getMonth() });

  // 수정 중인 기록의 id (null이면 새 기록 작성 모드)
  const [editingId, setEditingId] = useState(null);

  // 목록 복수 선택 삭제 모드. 켜져 있는 동안은 카드 탭이 선택/해제로 동작하고,
  // 꾹 누르면(long press) 언제든 수정 모드로 진입한다.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());

  // 지난 기록 카드의 "시간 열림" 상태. expandedIds(내용 펼침)와 똑같은 방식으로 카드 id
  // 단위 Set으로 관리하고 작품별로 저장해서, 어떤 카드의 시간을 열어봤는지 앱을 다시 켜도
  // 그대로 유지되게 한다(사라지면 사라진 상태로, 열려있으면 열린 상태로 저장됨).
  const [timeOpenIds, setTimeOpenIds] = useState(new Set());

  // 지난 기록 카드의 펼침/접힘 상태. 기본은 접힌 상태이고, 한 번 펼친 카드는
  // (currentWorkId별로) 저장해뒀다가 다음에 목록을 열었을 때도 그대로 펼쳐서 보여준다.
  const [expandedIds, setExpandedIds] = useState(new Set());

  // 지난 기록 목록은 이제 폼과 분리된 사이드 모달(드로어)에서 본다.
  // drawerMounted: Modal이 실제로 화면에 떠있는지 (닫힘 애니메이션이 끝나야 false가 됨)
  const [drawerMounted, setDrawerMounted] = useState(false);
  const drawerAnim = useRef(new Animated.Value(0)).current; // 0: 화면 밖(닫힘), 1: 열림

  const formScrollRef = useRef(null);

  // 해당 작품의 백업 키에 복구 가능한 손상 백업이 남아있는지 여부. 있으면 화면 상단에
  // 배너로 알리고, 사용자가 직접 "복구 시도" / "백업 삭제"를 고를 수 있게 한다.
  const [hasCorruptedBackup, setHasCorruptedBackup] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // 저장된 원본(raw)이 파싱되지 않거나 배열이 아닐 때, 잃어버리지 않도록 해당 작품의 백업 키에 보존
  const quarantineCorruptedData = useCallback(async (workId, raw) => {
    try {
      await AsyncStorage.setItem(backupKeyFor(workId), raw);
      setHasCorruptedBackup(true);
    } catch (backupErr) {
      console.warn('손상 데이터 백업 실패', backupErr);
    }
    Alert.alert(
      '기록을 불러오지 못했어요',
      '저장된 데이터 형식에 문제가 있어 목록을 복구하지 못했습니다. 손상된 원본은 기기에 별도로 백업해두었으니, 화면 상단의 "복구 시도" 버튼으로 다시 불러와 볼 수 있어요.'
    );
  }, []);

  // 1단계: 앱 시작 시 딱 한 번 — 작품 목록과 마지막으로 보던 작품을 불러온다.
  // 작품이 하나도 없으면(첫 실행, 또는 작품 구분이 없던 옛 버전에서 업데이트한 경우)
  // 예전 저장 방식의 데이터가 있는지 확인해서 "첫 번째 작품"으로 그대로 옮겨준다.
  useEffect(() => {
    (async () => {
      try {
        let loadedWorks = [];
        try {
          const rawWorks = await AsyncStorage.getItem(WORKS_KEY);
          if (rawWorks) {
            const parsed = JSON.parse(rawWorks);
            if (Array.isArray(parsed)) {
              loadedWorks = parsed.filter((w) => w && typeof w === 'object' && w.id && w.title);
            }
          }
        } catch (e) {
          console.warn('작품 목록 파싱 실패', e);
        }

        let savedCurrentId = null;
        try {
          savedCurrentId = await AsyncStorage.getItem(CURRENT_WORK_KEY);
        } catch (e) {
          // 무시하고 아래에서 첫 작품으로 대체
        }

        if (loadedWorks.length === 0) {
          const newWorkId = makeWorkId();
          const legacyRaw = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);

          if (legacyRaw) {
            // 예전 버전에서 쓰던 기록이 있다면 위치만 새 키로 그대로 옮긴다.
            // (실제 파싱/정규화는 2단계의 기록 로딩에서 동일하게 처리됨)
            await AsyncStorage.setItem(recordsKeyFor(newWorkId), legacyRaw).catch(() => {});
            const [legacyEntryDate, legacySearchDate, legacyBackup] = await Promise.all([
              AsyncStorage.getItem(LEGACY_LAST_ENTRY_DATE_KEY),
              AsyncStorage.getItem(LEGACY_LAST_SEARCH_DATE_KEY),
              AsyncStorage.getItem(LEGACY_BACKUP_KEY),
            ]);
            if (legacyEntryDate) await AsyncStorage.setItem(lastEntryDateKeyFor(newWorkId), legacyEntryDate).catch(() => {});
            if (legacySearchDate) await AsyncStorage.setItem(lastSearchDateKeyFor(newWorkId), legacySearchDate).catch(() => {});
            if (legacyBackup) await AsyncStorage.setItem(backupKeyFor(newWorkId), legacyBackup).catch(() => {});
          }

          loadedWorks = [
            {
              id: newWorkId,
              title: legacyRaw ? '첫 번째 작품' : '새 작품',
              createdAt: Date.now(),
            },
          ];
          await AsyncStorage.setItem(WORKS_KEY, JSON.stringify(loadedWorks)).catch(() => {});
          savedCurrentId = newWorkId;
        }

        const validCurrentId = loadedWorks.some((w) => w.id === savedCurrentId)
          ? savedCurrentId
          : loadedWorks[0].id;

        setWorks(loadedWorks);
        setCurrentWorkId(validCurrentId);
      } catch (e) {
        console.warn('작품 초기화 실패', e);
        Alert.alert('불러오기 실패', '작품 목록을 초기화하는 중 문제가 발생했어요.\n' + String(e));
      } finally {
        setWorksLoaded(true);
      }
    })();
  }, []);

  // 현재 작품 id가 바뀔 때마다(최초 로딩 포함) 그 작품의 저장소에서 기록을 불러온다.
  useEffect(() => {
    if (!worksLoaded || !currentWorkId) return;
    let cancelled = false;
    setLoaded(false);
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(recordsKeyFor(currentWorkId));
        let parsed = [];
        if (raw) {
          let isCorrupted = false;
          try {
            const result = JSON.parse(raw);
            // parsed가 배열이 아니면(예전/손상된 형식) 이후 forEach/map/filter에서 크래시가 나므로 반드시 검증
            if (Array.isArray(result)) {
              parsed = result;
            } else {
              console.warn('저장된 데이터가 배열이 아님');
              isCorrupted = true;
            }
          } catch (parseErr) {
            console.warn('데이터 파싱 실패', parseErr);
            isCorrupted = true;
          }
          if (isCorrupted) {
            await quarantineCorruptedData(currentWorkId, raw);
          } else {
            // id가 없는 레코드가 섞여 있으면(마이그레이션/수동 편집 등) 목록 렌더링이
            // 꼬일 수 있으므로, 불러오는 시점에 안전한 id를 채워 넣고 조용히 다시 저장해둔다.
            let needsBackfill = false;
            const normalized = parsed
              .filter((r) => r && typeof r === 'object')
              .map((r, i) => {
                if (!r.id) {
                  needsBackfill = true;
                  return { ...r, id: `legacy-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}` };
                }
                return r;
              });
            if (normalized.length !== parsed.length) needsBackfill = true;
            parsed = normalized;
            if (needsBackfill) {
              AsyncStorage.setItem(recordsKeyFor(currentWorkId), JSON.stringify(normalized)).catch((e) =>
                console.warn('id 보정 데이터 저장 실패', e)
              );
            }
          }
        }

        if (cancelled) return;
        setRecords(parsed);

        // 이전 실행에서 손상 백업을 만들어뒀지만 그때 복구하지 않고 앱을 닫은 경우에도
        // 백업이 남아있는지 확인해서 배너를 계속 보여준다.
        const existingBackup = await AsyncStorage.getItem(backupKeyFor(currentWorkId));
        if (cancelled) return;
        setHasCorruptedBackup(!!existingBackup);

        const savedEntryDate = await AsyncStorage.getItem(lastEntryDateKeyFor(currentWorkId));
        const parsedEntryDate = parseDateKey(savedEntryDate);
        if (cancelled) return;
        setDate(parsedEntryDate || new Date());

        const savedSearchDate = await AsyncStorage.getItem(lastSearchDateKeyFor(currentWorkId));
        const parsedSearchDate = parseDateKey(savedSearchDate);
        if (cancelled) return;
        setDateFilterPickerValue(parsedSearchDate || new Date());

        // 시작/종료 시간도 날짜와 마찬가지로 이 작품에서 마지막으로 쓰던 값을 복원한다.
        // (기준 날짜는 지금 이 순간의 Date를 쓰고 시/분만 덮어씀 — 날짜 자체는 위의
        // parsedEntryDate/오늘 날짜 로직이 이미 처리하므로 여기선 시/분만 신경 쓰면 됨)
        const [savedStartTime, savedEndTime] = await Promise.all([
          AsyncStorage.getItem(lastStartTimeKeyFor(currentWorkId)),
          AsyncStorage.getItem(lastEndTimeKeyFor(currentWorkId)),
        ]);
        if (cancelled) return;
        const parsedStartTime = parseTimeKey(savedStartTime, new Date());
        const parsedEndTime = parseTimeKey(savedEndTime, new Date());
        setStartTime(parsedStartTime || new Date());
        setEndTime(parsedEndTime || new Date());

        // 지난 기록 카드 중 이전에 펼쳐서 본 카드들의 id를 복원한다.
        const savedExpandedRaw = await AsyncStorage.getItem(expandedCardsKeyFor(currentWorkId));
        if (cancelled) return;
        let restoredExpanded = new Set();
        if (savedExpandedRaw) {
          try {
            const arr = JSON.parse(savedExpandedRaw);
            if (Array.isArray(arr)) restoredExpanded = new Set(arr);
          } catch (e) {
            console.warn('펼침 상태 파싱 실패', e);
          }
        }
        setExpandedIds(restoredExpanded);

        // 지난 기록 카드 중 이전에 시간을 열어서 본 카드들의 id를 복원한다.
        const savedTimeOpenRaw = await AsyncStorage.getItem(timeOpenCardsKeyFor(currentWorkId));
        if (cancelled) return;
        let restoredTimeOpen = new Set();
        if (savedTimeOpenRaw) {
          try {
            const arr = JSON.parse(savedTimeOpenRaw);
            if (Array.isArray(arr)) restoredTimeOpen = new Set(arr);
          } catch (e) {
            console.warn('시간 열림 상태 파싱 실패', e);
          }
        }
        setTimeOpenIds(restoredTimeOpen);

        // 작품을 바꾸면 이전 작품에서 하던 수정/선택 모드/필터 상태는 새 작품과
        // 무관하므로 초기화한다.
        setEditingId(null);
        setSelectMode(false);
        setSelectedIds(new Set());
        setDateFilter(null);
        setSelectedMonth('all');
      } catch (e) {
        console.warn('불러오기 실패', e);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentWorkId, worksLoaded, quarantineCorruptedData]);

  // 마지막으로 보던 작품을 기억해서, 앱을 다시 켜도 이어서 그 작품이 열리게 한다.
  useEffect(() => {
    if (!worksLoaded || !currentWorkId) return;
    AsyncStorage.setItem(CURRENT_WORK_KEY, currentWorkId).catch((e) =>
      console.warn('마지막 작품 저장 실패', e)
    );
  }, [currentWorkId, worksLoaded]);

  const persist = useCallback(
    async (next) => {
      const previous = records; // 저장 실패 시 되돌리기 위해 이전 상태를 보관
      setRecords(next); // 화면은 즉시 갱신(낙관적 업데이트)
      try {
        await AsyncStorage.setItem(recordsKeyFor(currentWorkId), JSON.stringify(next));
        return true;
      } catch (e) {
        // 실제 저장에 실패했으므로 화면 상태도 이전 값으로 롤백해서
        // "화면엔 있는데 재실행하면 사라지는" 데이터 불일치를 방지
        setRecords(previous);
        // 저장 실패의 흔한 원인 중 하나가 기기 저장 공간(AsyncStorage 용량) 부족이라,
        // 그냥 재시도만 안내하면 다음에도 계속 실패하므로 내보내기/오래된 기록 정리를 함께 안내한다.
        Alert.alert(
          '저장 실패',
          '기기에 저장하지 못했어요. 저장 공간이 부족한 경우일 수 있어요.\n\n' +
            '지금 바로 "지난 기록 > 내보내기"로 데이터를 백업해두고, 오래된 기록 일부를 선택 삭제하면 다시 저장할 수 있어요.\n\n' +
            String(e)
        );
        return false;
      }
    },
    [records, currentWorkId]
  );

  // 백업 원본을 다시 파싱해서 복구를 "시도"만 해보는 순수 함수.
  const tryParseBackup = (raw) => {
    try {
      const result = JSON.parse(raw);
      return Array.isArray(result) ? result : null;
    } catch (e) {
      return null;
    }
  };

  // 손상 백업 복구: 백업 원본을 다시 파싱해보고, 성공하면 현재 목록을
  // 덮어써도 될지 사용자에게 한 번 더 확인받은 뒤 반영한다.
  const restoreFromBackup = useCallback(async () => {
    setRestoring(true);
    try {
      const raw = await AsyncStorage.getItem(backupKeyFor(currentWorkId));
      if (!raw) {
        Alert.alert('백업 없음', '복구할 백업 데이터를 찾지 못했어요.');
        setHasCorruptedBackup(false);
        return;
      }
      const parsedRaw = tryParseBackup(raw);
      if (!parsedRaw) {
        Alert.alert(
          '복구 실패',
          '백업 원본도 정상적인 형식이 아니라 자동으로 복구할 수 없어요. 필요하면 개발자 도구로 직접 확인해야 합니다.'
        );
        return;
      }
      // 여기서도 id 없는 레코드가 섞여 있을 수 있으므로 동일하게 보정
      const parsed = parsedRaw
        .filter((r) => r && typeof r === 'object')
        .map((r, i) =>
          r.id ? r : { ...r, id: `restored-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}` }
        );
      Alert.alert(
        '백업에서 복구할까요?',
        `백업에서 ${parsed.length}개의 기록을 찾았습니다. 지금 화면의 목록을 이 백업 내용으로 덮어씁니다.`,
        [
          { text: '취소', style: 'cancel' },
          {
            text: '복구',
            onPress: async () => {
              const ok = await persist(parsed);
              if (ok) {
                await AsyncStorage.removeItem(backupKeyFor(currentWorkId)).catch(() => {});
                setHasCorruptedBackup(false);
                showToast('백업에서 복구했어요');
              }
            },
          },
        ]
      );
    } finally {
      setRestoring(false);
    }
  }, [persist, currentWorkId]);

  // 복구를 원하지 않을 때(백업 자체를 지우고 넘어가고 싶을 때) 배너를 없애기 위한 삭제
  const dismissCorruptedBackup = useCallback(() => {
    Alert.alert('백업 삭제', '보관 중인 손상 백업을 삭제할까요? 이 작업은 되돌릴 수 없습니다.', [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: async () => {
          await AsyncStorage.removeItem(backupKeyFor(currentWorkId)).catch(() => {});
          setHasCorruptedBackup(false);
        },
      },
    ]);
  }, [currentWorkId]);

  // ── 내보내기 / 가져오기 (기기 초기화·앱 삭제·재설치 대비 실제 백업) ──────────
  // 오프라인 개인용 앱이라 클라우드 동기화가 없으므로, 이 내보내기가 사실상
  // 유일한 진짜 백업 수단이다. JSON 파일로 만들어 공유 시트로 넘겨
  // 사용자가 원하는 곳(파일 앱, 드라이브, 메신저 등)에 직접 저장하게 한다.
  // 내보내기/가져오기 과정에서 캐시 디렉터리에 만들어지는 임시 파일을 정리한다.
  // 실패해도 앱 동작에는 영향이 없으므로 조용히 무시(다음에 OS가 알아서 정리해줌).
  const cleanupCacheFile = useCallback(async (uri) => {
    try {
      if (uri && FileSystem.cacheDirectory && uri.startsWith(FileSystem.cacheDirectory)) {
        await FileSystem.deleteAsync(uri, { idempotent: true });
      }
    } catch (e) {
      // 캐시 정리 실패는 치명적이지 않으므로 무시
    }
  }, []);

  const handleExportBackup = useCallback(async () => {
    try {
      const workTitle = works.find((w) => w.id === currentWorkId)?.title || '기록';
      const payload = {
        app: 'record-app-backup',
        exportedAt: new Date().toISOString(),
        version: 2,
        workTitle,
        records,
      };
      const safeTitle = workTitle.replace(/[\\/:*?"<>|]/g, '_');
      const fileName = `${safeTitle}_백업_${formatDateKey(new Date())}.json`;
      const fileUri = FileSystem.cacheDirectory + fileName;
      await FileSystem.writeAsStringAsync(fileUri, JSON.stringify(payload, null, 2), {
        encoding: FileSystem.EncodingType.UTF8,
      });

      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/json',
          dialogTitle: '기록 백업 내보내기',
          UTI: 'public.json',
        });
        // 공유 시트로 넘긴 뒤에는(사용자가 파일 앱/드라이브 등으로 이미 저장했으므로)
        // 캐시에 남겨둔 임시 파일은 필요 없으니 정리해서 캐시가 계속 쌓이는 것을 방지
        await cleanupCacheFile(fileUri);
      } else {
        Alert.alert('내보내기 완료', `백업 파일을 만들었어요.\n${fileUri}`);
      }
    } catch (e) {
      Alert.alert('내보내기 실패', '백업 파일을 만들지 못했어요.\n' + String(e));
    }
  }, [records, works, currentWorkId, cleanupCacheFile]);

  // 백업 JSON 파일을 골라서 불러온다. 기존 기록에 "추가"할지, 전체를 "교체"할지
  // 사용자가 고르게 해서 실수로 현재 데이터를 덮어쓰는 일을 막는다.
  const handleImportBackup = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;

      const fileUri = result.assets?.[0]?.uri;
      if (!fileUri) return;

      const raw = await FileSystem.readAsStringAsync(fileUri, { encoding: FileSystem.EncodingType.UTF8 });
      // 내용은 이미 raw에 담겼으니, DocumentPicker가 캐시에 복사해둔 원본 파일은
      // 더 이상 필요 없다. 여기서 바로 지워서 가져오기를 반복해도 캐시가 쌓이지 않게 한다.
      await cleanupCacheFile(fileUri);
      let parsedFile;
      try {
        parsedFile = JSON.parse(raw);
      } catch (e) {
        Alert.alert('가져오기 실패', '선택한 파일이 올바른 JSON 형식이 아니에요.');
        return;
      }

      // 우리 내보내기 형식({records:[...]})과, 예전 원본 배열 형식을 모두 지원
      const importedRaw = Array.isArray(parsedFile) ? parsedFile : parsedFile?.records;
      if (!Array.isArray(importedRaw)) {
        Alert.alert('가져오기 실패', '파일 안에서 기록 목록을 찾지 못했어요.');
        return;
      }
      // id가 없는 레코드가 섞여 있으면 목록/선택 로직이 꼬일 수 있으므로 가져오는 시점에 채워 넣는다.
      const imported = importedRaw
        .filter((r) => r && typeof r === 'object')
        .map((r, i) =>
          r.id ? r : { ...r, id: `imported-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}` }
        );

      Alert.alert(
        '가져오기',
        `파일에서 ${imported.length}개의 기록을 찾았습니다. 어떻게 반영할까요?`,
        [
          { text: '취소', style: 'cancel' },
          {
            text: '기존에 추가',
            onPress: async () => {
              const existingIds = new Set(records.map((r) => r.id));
              const merged = [
                ...records,
                ...imported.filter((r) => r && (!r.id || !existingIds.has(r.id))),
              ].sort((a, b) => getSortKey(b) - getSortKey(a));
              const ok = await persist(merged);
              if (ok) showToast('가져온 기록을 추가했어요');
            },
          },
          {
            text: '전체 교체',
            style: 'destructive',
            onPress: async () => {
              const ok = await persist([...imported].sort((a, b) => getSortKey(b) - getSortKey(a)));
              if (ok) showToast('기록을 교체했어요');
            },
          },
        ]
      );
    } catch (e) {
      Alert.alert('가져오기 실패', '파일을 읽는 중 문제가 발생했어요.\n' + String(e));
    }
  }, [records, persist, cleanupCacheFile]);

  // 내보내기/가져오기를 버튼 하나로 합쳐서 고르게 함
  const handleBackupMenu = useCallback(() => {
    Alert.alert('백업', '무엇을 할까요?', [
      { text: '취소', style: 'cancel' },
      { text: '내보내기', onPress: handleExportBackup },
      { text: '가져오기', onPress: handleImportBackup },
    ]);
  }, [handleExportBackup, handleImportBackup]);

  // 저장 완료 토스트: 짧게 떴다가 자동으로 사라지는 알림 (Alert처럼 확인을 누를 필요 없음)
  const [toastMessage, setToastMessage] = useState('');
  const toastOpacity = useRef(new Animated.Value(0)).current;

  const showToast = useCallback(
    (message) => {
      setToastMessage(message);
      toastOpacity.stopAnimation();
      Animated.sequence([
        Animated.timing(toastOpacity, { toValue: 1, duration: 150, useNativeDriver: true }),
        Animated.delay(1400),
        Animated.timing(toastOpacity, { toValue: 0, duration: 250, useNativeDriver: true }),
      ]).start();
    },
    [toastOpacity]
  );

  // 기록 작성용 달력에서 마지막으로 고른 날짜를 기억해뒀다가, 앱을 다시 켜도 그 날짜에서 시작하게 함
  useEffect(() => {
    if (!loaded || !currentWorkId) return;
    AsyncStorage.setItem(lastEntryDateKeyFor(currentWorkId), formatDateKey(date)).catch((e) =>
      console.warn('마지막 작성 날짜 저장 실패', e)
    );
  }, [date, loaded, currentWorkId]);

  // 날짜 찾기 달력도 마찬가지로 마지막 조회 날짜를 기억
  useEffect(() => {
    if (!loaded || !currentWorkId) return;
    AsyncStorage.setItem(lastSearchDateKeyFor(currentWorkId), formatDateKey(dateFilterPickerValue)).catch((e) =>
      console.warn('마지막 검색 날짜 저장 실패', e)
    );
  }, [dateFilterPickerValue, loaded, currentWorkId]);

  // 시작/종료 시간도 날짜와 동일하게, 마지막으로 쓴 값을 다음 기록에도 그대로 유지하기
  // 위해 저장해둔다. (이전에는 화면 state로만 남아있어서 앱을 재시작하면 사라졌음)
  useEffect(() => {
    if (!loaded || !currentWorkId) return;
    AsyncStorage.setItem(lastStartTimeKeyFor(currentWorkId), formatTimeKey(startTime)).catch((e) =>
      console.warn('마지막 시작 시간 저장 실패', e)
    );
  }, [startTime, loaded, currentWorkId]);

  useEffect(() => {
    if (!loaded || !currentWorkId) return;
    AsyncStorage.setItem(lastEndTimeKeyFor(currentWorkId), formatTimeKey(endTime)).catch((e) =>
      console.warn('마지막 종료 시간 저장 실패', e)
    );
  }, [endTime, loaded, currentWorkId]);

  const openListDrawer = () => {
    setDrawerMounted(true);
  };

  // Modal이 열려있는 동안(drawerMounted=true) 슬라이드 인 애니메이션 실행
  useEffect(() => {
    if (drawerMounted) {
      drawerAnim.setValue(0);
      Animated.timing(drawerAnim, { toValue: 1, duration: 240, useNativeDriver: true }).start();
    }
  }, [drawerMounted, drawerAnim]);

  // 슬라이드 아웃 애니메이션이 끝난 뒤에야 Modal을 실제로 닫아서(visible=false)
  // 닫히는 도중 내용이 뚝 끊겨 사라지는 것을 방지
  const closeListDrawer = useCallback(() => {
    Animated.timing(drawerAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => {
      setDrawerMounted(false);
    });
  }, [drawerAnim]);

  // 현재 화면에 저장되지 않은 작성/수정 중인 내용이 있는지 (작품 전환 시 실수로 날리는 것 방지용)
  const hasUnsavedFormInput = () => content.trim().length > 0 || place.trim().length > 0;

  const persistWorks = useCallback(async (nextWorks) => {
    setWorks(nextWorks);
    try {
      await AsyncStorage.setItem(WORKS_KEY, JSON.stringify(nextWorks));
      return true;
    } catch (e) {
      Alert.alert('저장 실패', '작품 목록을 저장하지 못했어요.\n' + String(e));
      return false;
    }
  }, []);

  const switchToWork = useCallback((workId) => {
    setCurrentWorkId(workId);
    setWorkSwitcherVisible(false);
  }, []);

  // 작품을 바꾸기 전에, 지금 폼에 저장 안 된 내용이 있으면 한 번 확인받는다.
  // (작품을 바꾸면 폼은 새 작품 기준으로 초기화되어 지금 쓰던 내용을 잃게 되므로)
  const requestSwitchWork = useCallback(
    (workId) => {
      if (workId === currentWorkId) {
        setWorkSwitcherVisible(false);
        return;
      }
      if (hasUnsavedFormInput()) {
        Alert.alert(
          '작성 중인 내용이 있어요',
          '다른 작품으로 전환하면 지금 쓰고 있는 내용은 저장되지 않고 사라져요. 그래도 전환할까요?',
          [
            { text: '취소', style: 'cancel' },
            { text: '전환', style: 'destructive', onPress: () => switchToWork(workId) },
          ]
        );
        return;
      }
      switchToWork(workId);
    },
    [currentWorkId, content, place, switchToWork]
  );

  const handleDeleteWork = useCallback(
    (workId) => {
      const target = works.find((w) => w.id === workId);
      if (!target) return;
      if (works.length <= 1) {
        Alert.alert('안내', '마지막 남은 작품은 삭제할 수 없어요. 먼저 새 작품을 만들어주세요.');
        return;
      }
      Alert.alert(
        '작품을 삭제할까요?',
        `"${target.title}"의 모든 기록이 함께 삭제되며 되돌릴 수 없습니다.`,
        [
          { text: '취소', style: 'cancel' },
          {
            text: '삭제',
            style: 'destructive',
            onPress: async () => {
              const next = works.filter((w) => w.id !== workId);
              const ok = await persistWorks(next);
              if (!ok) return;
              await Promise.all([
                AsyncStorage.removeItem(recordsKeyFor(workId)),
                AsyncStorage.removeItem(backupKeyFor(workId)),
                AsyncStorage.removeItem(lastEntryDateKeyFor(workId)),
                AsyncStorage.removeItem(lastSearchDateKeyFor(workId)),
                AsyncStorage.removeItem(lastStartTimeKeyFor(workId)),
                AsyncStorage.removeItem(lastEndTimeKeyFor(workId)),
                AsyncStorage.removeItem(expandedCardsKeyFor(workId)),
                AsyncStorage.removeItem(timeOpenCardsKeyFor(workId)),
              ]).catch(() => {});
              if (currentWorkId === workId) {
                setCurrentWorkId(next[0].id);
              }
            },
          },
        ]
      );
    },
    [works, currentWorkId, persistWorks]
  );

  const openCreateWorkModal = () => setWorkNameModal({ mode: 'create', text: '' });
  const openRenameWorkModal = (work) => setWorkNameModal({ mode: 'rename', workId: work.id, text: work.title });
  const closeWorkNameModal = () => setWorkNameModal(null);

  // 새 작품 추가 / 제목 수정 모달의 공용 제출 핸들러
  const submitWorkNameModal = () => {
    if (!workNameModal) return;
    const trimmed = workNameModal.text.trim();
    if (!trimmed) {
      Alert.alert('안내', '작품 제목을 입력해주세요.');
      return;
    }
    if (workNameModal.mode === 'create') {
      const newWork = { id: makeWorkId(), title: trimmed, createdAt: Date.now() };
      persistWorks([...works, newWork]);
      setWorkNameModal(null);
      requestSwitchWork(newWork.id);
    } else {
      const next = works.map((w) => (w.id === workNameModal.workId ? { ...w, title: trimmed } : w));
      persistWorks(next);
      setWorkNameModal(null);
    }
  };

  const resetForm = useCallback(() => {
    // 날짜/시작·종료 시간은 초기화하지 않는다 — 마지막으로 사용한 값을 다음 기록에도 그대로 유지
    setWeather('sunny');
    setPlace('');
    setContent('');
    setEditingId(null);
  }, []);

  // 저장 중 버튼을 연타해서 같은 기록이 두 번 저장되는 것을 막기 위한 플래그
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!currentWorkId || !loaded || saving) return;
    if (!content.trim()) {
      Alert.alert('안내', '있었던 일을 입력해주세요.');
      return;
    }
    // 선택한 날짜 + 선택한 시/분을 합쳐 실제 시각을 만들어서 정확한 정렬에 사용
    // (오전/오후 문자열을 그대로 비교하면 "오전 12:00"(자정) 같은 경우 순서가 어긋남)
    const startAt = new Date(date.getFullYear(), date.getMonth(), date.getDate(), startTime.getHours(), startTime.getMinutes());
    const endAt = new Date(date.getFullYear(), date.getMonth(), date.getDate(), endTime.getHours(), endTime.getMinutes());
    if (endAt < startAt) {
      Alert.alert('안내', '종료 시간이 시작 시간보다 빠를 수 없어요.');
      return;
    }

    // 신규 저장/수정 모두 실수로 바로 반영되지 않도록 한 번 더 확인받는다.
    if (editingId) {
      Alert.alert('수정하시겠습니까?', '기존 기록의 내용이 지금 입력한 내용으로 바뀝니다.', [
        { text: '취소', style: 'cancel' },
        { text: '수정', style: 'destructive', onPress: () => performSave() },
      ]);
    } else {
      Alert.alert('저장하시겠습니까?', '입력한 내용을 새 기록으로 저장합니다.', [
        { text: '취소', style: 'cancel' },
        { text: '저장', onPress: () => performSave() },
      ]);
    }
  };

  const performSave = async () => {
    if (saving) return; // 확인 Alert가 뜬 사이 버튼이 다시 눌려도 두 번 실행되지 않도록 방어
    setSaving(true);
    try {
      const monthKey = `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
      const dateKey = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      const startAt = new Date(date.getFullYear(), date.getMonth(), date.getDate(), startTime.getHours(), startTime.getMinutes());

      if (editingId) {
        // 기존 기록 수정: id/createdAt은 유지하고 나머지 내용만 갱신
        const next = records
          .map((r) =>
            r.id === editingId
              ? {
                  ...r,
                  date: dateKey,
                  dateDisplay: formatDate(date),
                  monthKey,
                  startTime: formatTime(startTime),
                  endTime: formatTime(endTime),
                  startHour: startTime.getHours(),
                  endHour: endTime.getHours(),
                  sortKey: startAt.getTime(),
                  weather,
                  place: place.trim(),
                  content: content.trim(),
                }
              : r
          )
          .sort((a, b) => getSortKey(b) - getSortKey(a));
        const ok = await persist(next);
        if (ok) showToast('수정되었어요');
      } else {
        const newRecord = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          date: dateKey,
          dateDisplay: formatDate(date),
          monthKey,
          startTime: formatTime(startTime),
          endTime: formatTime(endTime),
          startHour: startTime.getHours(),
          endHour: endTime.getHours(),
          sortKey: startAt.getTime(),
          weather,
          place: place.trim(),
          content: content.trim(),
          createdAt: Date.now(),
        };
        const next = [newRecord, ...records].sort((a, b) => getSortKey(b) - getSortKey(a));
        const ok = await persist(next);
        if (ok) {
          showToast('저장되었어요');
          // 다음 기록은 보통 이 기록이 끝난 시점부터 이어지므로, 종료 시간을
          // 다음 기록의 시작 시간으로 미리 채워둔다. (수정 저장 시에는 적용하지 않음)
          setStartTime(endTime);
        }
      }
      resetForm();
    } finally {
      setSaving(false);
    }
  };

  // 실제로 폼에 값을 채워넣고 수정 모드로 전환하는 부분.
  // handleEdit에서 "덮어써도 되는지" 확인이 끝난 뒤에만 호출된다.
  const applyEdit = useCallback((item) => {
    // 폼에 기존 값 채워넣고 수정 모드로 전환, 화면 맨 위로 스크롤
    const [y, m, d] = (item.date || '').split('-').map(Number);
    const baseDate = y && m && d ? new Date(y, m - 1, d) : new Date();

    const parseTimeToDate = (base, timeStr, hourFallback) => {
      const next = new Date(base);
      if (typeof hourFallback === 'number') {
        next.setHours(hourFallback);
      }
      const parsedTime = parsePeriodTimeString(timeStr);
      if (parsedTime) {
        next.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
      }
      return next;
    };

    setDate(baseDate);
    setStartTime(parseTimeToDate(baseDate, item.startTime, item.startHour));
    setEndTime(parseTimeToDate(baseDate, item.endTime, item.endHour));
    setWeather(item.weather || 'sunny');
    setPlace(item.place || '');
    setContent(item.content || '');
    setEditingId(item.id);

    // 목록은 드로어(사이드 모달) 안에 있으므로, 수정하러 들어가면 드로어를 닫고
    // 폼이 있는 메인 화면 맨 위로 스크롤해서 바로 수정할 수 있게 한다.
    closeListDrawer();
    try {
      formScrollRef.current?.scrollTo?.({ y: 0, animated: true });
    } catch (e) {
      // 스크롤할 대상이 없는 경우 조용히 무시
    }
  }, [closeListDrawer]);

  // 지난 기록을 꾹 눌러 수정하러 들어가기 전에, 지금 폼에 저장 안 된 내용(새로 작성 중이거나
  // 다른 기록을 수정하던 중)이 있으면 먼저 확인을 받는다. 확인 없이 바로 덮어쓰면 작성 중이던
  // 내용이 예고 없이 사라지기 때문.
  const handleEdit = useCallback(
    (item) => {
      // 같은 기록을 다시 누른 경우는 덮어쓸 내용이 없으므로 바로 진행
      if (editingId === item.id) {
        applyEdit(item);
        return;
      }
      if (hasUnsavedFormInput()) {
        Alert.alert(
          '작성 중인 내용이 있어요',
          '다른 기록을 불러오면 지금 쓰고 있는 내용은 저장되지 않고 사라져요. 그래도 불러올까요?',
          [
            { text: '취소', style: 'cancel' },
            { text: '불러오기', style: 'destructive', onPress: () => applyEdit(item) },
          ]
        );
        return;
      }
      applyEdit(item);
    },
    [editingId, content, place, applyEdit]
  );

  const handleCancelEdit = () => {
    resetForm();
  };

  // 선택 모드 on/off. 켜질 때는 이전 선택 내역을 비우고, 작성 중이던 수정 폼도 정리해서
  // "폼은 수정 중인데 목록은 선택 중"인 어중간한 상태를 방지한다.
  const toggleSelectMode = useCallback(() => {
    setSelectMode((prev) => {
      const next = !prev;
      setSelectedIds(new Set());
      if (next && editingId) resetForm();
      return next;
    });
  }, [editingId, resetForm]);

  // 지난 기록의 모든 카드 시간을 한 번에 열고/닫는 토글은 표시 중인 기록 목록(displayedRecords)이
  // 필요해서 그 값이 정의된 아래쪽(재정렬/필터 useMemo 이후)에서 선언한다.

  const toggleSelectItem = useCallback((id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // 카드를 탭해서 내용을 펼치거나 접을 때 호출. 펼침 상태는 다음에 앱을 다시 열어도
  // 그대로 유지되도록 작품별로 저장해둔다.
  const toggleCardExpanded = useCallback(
    (id) => {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        if (currentWorkId) {
          AsyncStorage.setItem(expandedCardsKeyFor(currentWorkId), JSON.stringify(Array.from(next))).catch((e) =>
            console.warn('펼침 상태 저장 실패', e)
          );
        }
        return next;
      });
    },
    [currentWorkId]
  );

  // 기록이 삭제되거나(선택 삭제, 가져오기의 "전체 교체" 등) records 배열이 바뀌면,
  // 더 이상 존재하지 않는 기록의 펼침 상태가 저장소에 계속 쌓여있지 않도록 실제
  // 기록 목록과 동기화해서 정리한다. records가 바뀔 때마다 자동으로 돌기 때문에
  // 앞으로 기록을 지우는 경로가 추가되더라도 여기서 한 번에 정리된다.
  useEffect(() => {
    if (!loaded || !currentWorkId) return;
    setExpandedIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(records.map((r) => r.id));
      let changed = false;
      const next = new Set();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      if (!changed) return prev;
      AsyncStorage.setItem(expandedCardsKeyFor(currentWorkId), JSON.stringify(Array.from(next))).catch((e) =>
        console.warn('펼침 상태 정리 실패', e)
      );
      return next;
    });
  }, [records, loaded, currentWorkId]);

  // 카드의 시계 아이콘을 탭해서 시간을 열거나 닫을 때 호출. 펼침 상태와 마찬가지로
  // 다음에 앱을 다시 열어도 열려 있던 카드는 열린 채로, 닫혀 있던 카드는 닫힌 채로
  // 보이도록 작품별로 저장해둔다.
  const toggleCardTimeOpen = useCallback(
    (id) => {
      setTimeOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        if (currentWorkId) {
          AsyncStorage.setItem(timeOpenCardsKeyFor(currentWorkId), JSON.stringify(Array.from(next))).catch((e) =>
            console.warn('시간 열림 상태 저장 실패', e)
          );
        }
        return next;
      });
    },
    [currentWorkId]
  );

  // 기록이 삭제되면 더 이상 존재하지 않는 기록의 "시간 열림" 상태도 저장소에 계속
  // 쌓여있지 않도록 실제 기록 목록과 동기화해서 정리한다. (펼침 상태 정리 useEffect와 동일한 방식)
  useEffect(() => {
    if (!loaded || !currentWorkId) return;
    setTimeOpenIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(records.map((r) => r.id));
      let changed = false;
      const next = new Set();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      if (!changed) return prev;
      AsyncStorage.setItem(timeOpenCardsKeyFor(currentWorkId), JSON.stringify(Array.from(next))).catch((e) =>
        console.warn('시간 열림 상태 정리 실패', e)
      );
      return next;
    });
  }, [records, loaded, currentWorkId]);

  const handleDeleteSelected = useCallback(() => {
    const count = selectedIds.size;
    if (count === 0) return;
    Alert.alert('삭제', `선택한 ${count}개의 기록을 삭제할까요?`, [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: async () => {
          const next = records.filter((r) => !selectedIds.has(r.id));
          const ok = await persist(next);
          if (ok) {
            if (editingId && selectedIds.has(editingId)) resetForm();
            setSelectedIds(new Set());
            setSelectMode(false);
            showToast('삭제되었어요');
          }
        },
      },
    ]);
  }, [selectedIds, records, persist, editingId, resetForm, showToast]);

  const weatherEmoji = (key) => WEATHER_OPTIONS.find((w) => w.key === key)?.emoji ?? '';

  // 기록이 있는 날짜 목록 (yyyy-mm-dd) - 두 달력(작성용/찾기용)에서 마킹 표시에 사용
  const recordDateSet = useMemo(() => {
    const set = new Set();
    records.forEach((r) => {
      const key = getDateKey(r);
      if (key) set.add(key);
    });
    return set;
  }, [records]);

  // 기록이 많아질 때를 대비한 월별 필터 옵션 (기록 개수도 함께 표시)
  const monthOptions = useMemo(() => {
    const counts = new Map();
    records.forEach((r) => {
      const key = getMonthKey(r);
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [records]);

  const displayedRecords = useMemo(() => {
    if (dateFilter) return records.filter((r) => getDateKey(r) === dateFilter);
    if (selectedMonth === 'all') return records;
    return records.filter((r) => getMonthKey(r) === selectedMonth);
  }, [records, selectedMonth, dateFilter]);

  // 지금 화면에 보이는(필터링된) 기록이 전부 시간 열림 상태인지 여부.
  // "전체 시간 열기/닫기" 버튼의 활성 표시(및 다음에 누르면 열지 닫을지 판단)에 쓰인다.
  const allTimesOpen = useMemo(
    () => displayedRecords.length > 0 && displayedRecords.every((r) => timeOpenIds.has(r.id)),
    [displayedRecords, timeOpenIds]
  );

  // 선택 버튼 왼쪽의 "전체 시간 열기/닫기" 버튼에서 호출한다. 지금 보이는 기록이 전부
  // 열려 있으면 전부 닫고, 하나라도 닫혀 있으면 전부 연다. allOpen 여부는 매번 최신 상태
  // (prev)를 기준으로 다시 계산하므로, 버튼을 빠르게 연달아 누르거나 다른 곳에서 개별
  // 카드를 막 닫은 직후에 눌러도 어긋나지 않는다. 바뀐 결과는 한 번만 저장소에 써서
  // (카드 개수만큼 여러 번 쓰지 않음) 디스크 I/O도 최소화한다.
  const toggleAllTimesOpen = useCallback(() => {
    setTimeOpenIds((prev) => {
      const displayedIds = displayedRecords.map((r) => r.id);
      const allOpen = displayedIds.length > 0 && displayedIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allOpen) {
        displayedIds.forEach((id) => next.delete(id));
      } else {
        displayedIds.forEach((id) => next.add(id));
      }
      if (currentWorkId) {
        AsyncStorage.setItem(timeOpenCardsKeyFor(currentWorkId), JSON.stringify(Array.from(next))).catch((e) =>
          console.warn('시간 열림 상태 저장 실패', e)
        );
      }
      return next;
    });
  }, [displayedRecords, currentWorkId]);

  const renderItem = useCallback(
    ({ item }) => {
      const isSelected = selectedIds.has(item.id);
      return (
        <RecordCard
          item={item}
          isSelected={isSelected}
          isEditing={editingId === item.id}
          isExpanded={expandedIds.has(item.id)}
          isTimeOpen={timeOpenIds.has(item.id)}
          selectMode={selectMode}
          weatherIcon={weatherEmoji(item.weather)}
          onToggleSelect={toggleSelectItem}
          onRequestEdit={handleEdit}
          onToggleExpand={toggleCardExpanded}
          onToggleTime={toggleCardTimeOpen}
        />
      );
    },
    // onToggleSelect/onRequestEdit/onToggleExpand/onToggleTime은 useCallback으로 고정된
    // 참조라 여기 넣지 않아도 안전하지만, 명시성을 위해 남겨둠. records는 본문에서 쓰지
    // 않으므로 제외해서 기록이 늘어나도(수정/삭제/추가 시) 리스트 전체가 불필요하게
    // 다시 렌더링되지 않게 함. timeOpenIds는 값이 바뀔 때만 화면에 떠 있는 카드들에
    // 새 열림 상태를 전달하기 위해 포함.
    [editingId, selectMode, selectedIds, expandedIds, timeOpenIds, toggleSelectItem, handleEdit, toggleCardExpanded, toggleCardTimeOpen]
  );



  // 기록이 많아져도 하루 단위로 묶어 스크롤하며 스캔하기 쉽게 함.
  // 날짜는 이제 카드 안이 아니라 섹션(날짜) 헤더에 한 번만 표시되고, 스크롤 중 상단에 고정됨.
  const sections = useMemo(() => {
    const groups = new Map();
    displayedRecords.forEach((r) => {
      const key = getDateKey(r) || '날짜 미상';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    });
    return Array.from(groups.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, data]) => ({ title: key, data }));
  }, [displayedRecords]);

  const renderSectionHeader = useCallback(
    ({ section }) => {
      const relativeLabel = getRelativeDayLabel(section.title);
      // 토요일(6)/일요일(0)은 배경과 어울리는 부드러운 빨간색으로 구분해서
      // 목록을 훑어볼 때 주말인지 한눈에 알아볼 수 있게 한다. 날짜 숫자 자체는
      // 그대로 두고, "(요일)" 괄호 단위만 통째로 색을 입혀서 하나의 표시로 보이게 한다.
      const targetDate = parseDateKey(section.title);
      const dayOfWeek = targetDate ? targetDate.getDay() : null;
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const weekdayLabel = targetDate ? WEEKDAYS[dayOfWeek] : null;
      return (
        <View style={styles.sectionHeader}>
          <View style={styles.sectionHeaderRow}>
            <View style={[styles.sectionHeaderAccent, isWeekend && styles.sectionHeaderAccentWeekend]} />
            <Text style={styles.sectionHeaderText}>
              {weekdayLabel ? section.title : getDisplayDate(section.title)}
              {weekdayLabel && (
                <Text style={[styles.sectionHeaderText, isWeekend && styles.sectionHeaderTextWeekend]}>
                  {' '}
                  ({weekdayLabel})
                </Text>
              )}
              {relativeLabel && <Text style={styles.sectionHeaderBadge}>  · {relativeLabel}</Text>}
            </Text>
          </View>
        </View>
      );
    },
    []
  );

  // 드로어 상단 탭에 표시할 현재 필터 요약 (전체 / 고른 날짜)
  const listFilterLabel = dateFilter ? getDisplayDate(dateFilter) : `전체 (${records.length})`;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <StatusBar style="auto" />

      {/* 메인 화면: 이제 기록 작성/수정 폼만 보여준다. 지난 기록 목록은 오른쪽에서
          슬라이드로 열리는 사이드 모달(드로어)에서 따로 확인한다. */}
      <ScrollView
        ref={formScrollRef}
        style={styles.flex}
        contentContainerStyle={styles.formScreenContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        <View style={[styles.form, { paddingTop: insets.top + 12 }]}>
          {hasCorruptedBackup && (
            <View style={styles.backupBanner}>
              <Text style={styles.backupBannerText}>
                이전에 불러오지 못한 손상 데이터의 백업이 남아있어요.
              </Text>
              <View style={styles.backupBannerRow}>
                <TouchableOpacity
                  style={styles.backupBannerButton}
                  onPress={restoreFromBackup}
                  disabled={restoring}
                >
                  <Text style={styles.backupBannerButtonText}>{restoring ? '확인 중…' : '복구 시도'}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.backupBannerButtonGhost} onPress={dismissCorruptedBackup}>
                  <Text style={styles.backupBannerButtonGhostText}>백업 삭제</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          <View style={styles.formTopRow}>
            <Text style={styles.title} numberOfLines={1}>
              {editingId ? '기록 수정' : '기록'}
            </Text>
            <View style={styles.formTopButtonsRow}>
              <TouchableOpacity
                style={styles.headerWorkButton}
                onPress={() => setWorkSwitcherVisible(true)}
                disabled={!worksLoaded}
              >
                <Text style={styles.headerWorkButtonText} numberOfLines={1}>
                  작품
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.headerBackupButton} onPress={handleBackupMenu}>
                <Text style={styles.headerBackupButtonText} numberOfLines={1}>
                  백업
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.openListButton} onPress={openListDrawer}>
                <Text style={styles.openListButtonText} numberOfLines={1}>
                  지난 기록 ▸
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <TouchableOpacity style={styles.pickerButton} onPress={() => setShowDatePicker((v) => !v)}>
            <Text style={styles.pickerButtonText}>{formatDate(date)}</Text>
          </TouchableOpacity>
          {showDatePicker && (
            <View style={styles.inlinePickerWrap}>
              <CalendarPicker
                value={date}
                onChange={setDate}
                markedDates={recordDateSet}
                onViewChange={(year, month) => {
                  entryDateViewRef.current = { year, month };
                }}
              />
              <TouchableOpacity
                style={styles.inlinePickerDoneButton}
                onPress={() => {
                  setShowDatePicker(false);
                  // 날짜를 직접 탭하지 않고 월만 넘겨봤다면(선택한 날짜가 그대로라면),
                  // 지금 보고 있는 월의 1일로 기본 설정한다.
                  const { year, month } = entryDateViewRef.current;
                  setDate((prev) => {
                    if (prev.getFullYear() === year && prev.getMonth() === month) return prev;
                    return new Date(year, month, 1);
                  });
                }}
              >
                <Text style={styles.inlinePickerDoneText}>완료</Text>
              </TouchableOpacity>
            </View>
          )}

          <View style={styles.row}>
            <View style={styles.rowItem}>
              <View style={styles.periodRow}>
                <TouchableOpacity
                  style={[styles.periodButton, !isPM(startTime) && styles.periodButtonSelected]}
                  onPress={() => setStartTime(withPeriod(startTime, false))}
                >
                  <Text style={[styles.periodButtonText, !isPM(startTime) && styles.periodButtonTextSelected]}>
                    오전
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.periodButton, isPM(startTime) && styles.periodButtonSelected]}
                  onPress={() => setStartTime(withPeriod(startTime, true))}
                >
                  <Text style={[styles.periodButtonText, isPM(startTime) && styles.periodButtonTextSelected]}>
                    오후
                  </Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity style={styles.pickerButton} onPress={() => setShowStartPicker((v) => !v)}>
                <Text
                  style={styles.pickerButtonText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                >
                  {formatTime(startTime)}
                </Text>
              </TouchableOpacity>
              {showStartPicker && (
                <View style={styles.inlinePickerWrap}>
                  <TimePicker value={startTime} onChange={setStartTime} />
                  <TouchableOpacity
                    style={styles.inlinePickerDoneButton}
                    onPress={() => setShowStartPicker(false)}
                  >
                    <Text style={styles.inlinePickerDoneText}>완료</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>

            <View style={styles.rowItem}>
              <View style={styles.periodRow}>
                <TouchableOpacity
                  style={[styles.periodButton, !isPM(endTime) && styles.periodButtonSelected]}
                  onPress={() => setEndTime(withPeriod(endTime, false))}
                >
                  <Text style={[styles.periodButtonText, !isPM(endTime) && styles.periodButtonTextSelected]}>
                    오전
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.periodButton, isPM(endTime) && styles.periodButtonSelected]}
                  onPress={() => setEndTime(withPeriod(endTime, true))}
                >
                  <Text style={[styles.periodButtonText, isPM(endTime) && styles.periodButtonTextSelected]}>
                    오후
                  </Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity style={styles.pickerButton} onPress={() => setShowEndPicker((v) => !v)}>
                <Text
                  style={styles.pickerButtonText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                >
                  {formatTime(endTime)}
                </Text>
              </TouchableOpacity>
              {showEndPicker && (
                <View style={styles.inlinePickerWrap}>
                  <TimePicker value={endTime} onChange={setEndTime} />
                  <TouchableOpacity
                    style={styles.inlinePickerDoneButton}
                    onPress={() => setShowEndPicker(false)}
                  >
                    <Text style={styles.inlinePickerDoneText}>완료</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.weatherRow}
            contentContainerStyle={styles.weatherRowContent}
          >
            {WEATHER_OPTIONS.map((w) => (
              <TouchableOpacity
                key={w.key}
                onPress={() => setWeather(w.key)}
                style={[styles.weatherButton, weather === w.key && styles.weatherButtonSelected]}
              >
                <Text style={styles.weatherEmoji}>{w.emoji}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <View style={styles.placeWrap}>
            <TextInput
              style={styles.placeInput}
              placeholder="장소"
              placeholderTextColor="#B0A38F"
              value={place}
              onChangeText={setPlace}
            />
          </View>

          <View style={styles.contentWrap}>
            <TextInput
              style={styles.input}
              placeholder="무슨 일이 있었나요?"
              placeholderTextColor="#B0A38F"
              value={content}
              onChangeText={setContent}
              multiline
              scrollEnabled
            />
          </View>

          <View style={styles.saveRow}>
            {!!editingId && (
              <TouchableOpacity style={styles.cancelEditButton} onPress={handleCancelEdit}>
                <Text style={styles.cancelEditButtonText}>취소</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.addButton} onPress={handleSave} disabled={!loaded || saving}>
              <Text style={styles.addButtonText}>
                {saving ? '저장 중…' : editingId ? '수정 완료' : '기록 저장'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>

      <ListDrawer
        drawerMounted={drawerMounted}
        closeListDrawer={closeListDrawer}
        drawerAnim={drawerAnim}
        loaded={loaded}
        sections={sections}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        recordsCount={records.length}
        dateFilter={dateFilter}
        selectedMonth={selectedMonth}
        displayedRecordsCount={displayedRecords.length}
        selectMode={selectMode}
        selectedIds={selectedIds}
        toggleSelectMode={toggleSelectMode}
        allTimesOpen={allTimesOpen}
        toggleAllTimesOpen={toggleAllTimesOpen}
        handleDeleteSelected={handleDeleteSelected}
        showDateFilterPicker={showDateFilterPicker}
        setShowDateFilterPicker={setShowDateFilterPicker}
        dateFilterPickerValue={dateFilterPickerValue}
        setDateFilterPickerValue={setDateFilterPickerValue}
        recordDateSet={recordDateSet}
        setDateFilter={setDateFilter}
        setSelectedMonth={setSelectedMonth}
        dateFilterViewRef={dateFilterViewRef}
        listFilterLabel={listFilterLabel}
        setShowMonthPicker={setShowMonthPicker}
      />

      <Modal
        visible={showMonthPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowMonthPicker(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setShowMonthPicker(false)}
        >
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>월별로 보기</Text>
            {/* 월 옵션이 많아져 modalContent의 maxHeight(70%)를 넘기면 하단 항목이
                잘려서 선택 자체가 불가능해지므로 ScrollView로 감싸 항상 끝까지 스크롤 가능하게 함 */}
            <ScrollView bounces={false}>
              <TouchableOpacity
                style={styles.modalOption}
                onPress={() => {
                  setSelectedMonth('all');
                  setDateFilter(null);
                  setShowMonthPicker(false);
                }}
              >
                <Text style={[styles.modalOptionText, selectedMonth === 'all' && styles.modalOptionTextSelected]}>
                  전체 ({records.length})
                </Text>
              </TouchableOpacity>
              {monthOptions.map(([key, count]) => (
                <TouchableOpacity
                  key={key}
                  style={styles.modalOption}
                  onPress={() => {
                    setSelectedMonth(key);
                    setDateFilter(null);
                    setShowMonthPicker(false);
                  }}
                >
                  <Text style={[styles.modalOptionText, selectedMonth === key && styles.modalOptionTextSelected]}>
                    {formatMonthLabel(key)} ({count})
                  </Text>
                </TouchableOpacity>
              ))}
              {monthOptions.length === 0 && (
                <Text style={styles.modalEmptyText}>표시할 월이 아직 없어요.</Text>
              )}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>

      <Modal
        visible={workSwitcherVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setWorkSwitcherVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setWorkSwitcherVisible(false)}
        >
          <TouchableOpacity activeOpacity={1} style={styles.modalContent} onPress={() => {}}>
            <Text style={styles.modalTitle}>작품 선택</Text>
            <ScrollView bounces={false} style={styles.workListScroll}>
              {works.map((w) => (
                <View key={w.id} style={styles.workRow}>
                  <TouchableOpacity style={styles.workRowMain} onPress={() => requestSwitchWork(w.id)}>
                    <Text
                      style={[styles.workRowTitle, w.id === currentWorkId && styles.workRowTitleActive]}
                      numberOfLines={1}
                    >
                      {w.id === currentWorkId ? '✓ ' : ''}
                      {w.title}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    onPress={() => openRenameWorkModal(w)}
                  >
                    <Text style={styles.workRowIcon}>✏️</Text>
                  </TouchableOpacity>
                  {works.length > 1 && (
                    <TouchableOpacity
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      onPress={() => handleDeleteWork(w.id)}
                    >
                      <Text style={styles.workRowIcon}>🗑️</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.workAddButton} onPress={openCreateWorkModal}>
              <Text style={styles.workAddButtonText}>+ 새 작품</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      <Modal
        visible={!!workNameModal}
        transparent
        animationType="fade"
        onRequestClose={closeWorkNameModal}
      >
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={closeWorkNameModal}>
          <TouchableOpacity activeOpacity={1} style={styles.modalContent} onPress={() => {}}>
            <Text style={styles.modalTitle}>
              {workNameModal?.mode === 'create' ? '새 작품' : '작품 제목 수정'}
            </Text>
            <TextInput
              style={styles.workNameInput}
              value={workNameModal?.text ?? ''}
              onChangeText={(t) => setWorkNameModal((prev) => (prev ? { ...prev, text: t } : prev))}
              placeholder="작품 제목"
              autoFocus
              onSubmitEditing={submitWorkNameModal}
            />
            <View style={styles.workNameModalButtonsRow}>
              <TouchableOpacity style={styles.cancelEditButton} onPress={closeWorkNameModal}>
                <Text style={styles.cancelEditButtonText}>취소</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.addButton} onPress={submitWorkNameModal}>
                <Text style={styles.addButtonText}>
                  {workNameModal?.mode === 'create' ? '추가' : '수정'}
                </Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      <Animated.View
        pointerEvents="none"
        style={[styles.toastWrap, { opacity: toastOpacity }]}
      >
        <View style={styles.toastBubble}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </View>
      </Animated.View>
    </KeyboardAvoidingView>
  );
}

// useSafeAreaInsets를 쓰려면 SafeAreaProvider가 App보다 바깥에 있어야 하므로,
// 실제 화면 내용(App)을 SafeAreaProvider로 한 번 감싸주는 최상위 컴포넌트.
export default function Root() {
  return (
    <SafeAreaProvider>
      <App />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#FBF6F0' },
  listContent: { paddingBottom: 260 },
  formScreenContent: { paddingBottom: 60 },
  form: {
    padding: 20,
    // paddingTop은 실제 렌더링 시 insets.top 기반 인라인 값으로 덮어씀 (기기별 안전영역 반영)
  },
  formTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    gap: 10,
    flexWrap: 'wrap',
  },
  formTopButtonsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  backupBanner: {
    backgroundColor: '#FDECC8',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E8C27A',
    padding: 12,
    marginBottom: 16,
  },
  backupBannerText: { fontSize: 24, color: '#6B4A1E', marginBottom: 8 },
  backupBannerRow: { flexDirection: 'row', gap: 10 },
  backupBannerButton: {
    backgroundColor: '#CC8259',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  backupBannerButtonText: { color: '#fff', fontSize: 22, fontWeight: '700' },
  backupBannerButtonGhost: {
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#B0855A',
  },
  backupBannerButtonGhostText: { color: '#6B4A1E', fontSize: 22, fontWeight: '600' },
  headerBackupButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#E8DCC8',
  },
  headerBackupButtonText: { fontSize: 20, fontWeight: '600', color: '#3E362D' },
  // 헤더의 '작품' 버튼: 백업 버튼과 완전히 같은 톤으로 통일
  headerWorkButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#E8DCC8',
  },
  headerWorkButtonText: { fontSize: 20, fontWeight: '600', color: '#3E362D' },
  workListScroll: { maxHeight: 320 },
  workRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F0E7D8',
  },
  workRowMain: { flex: 1 },
  workRowTitle: { fontSize: 26, color: '#4A4038' },
  workRowTitleActive: { color: '#8A4B2E', fontWeight: '700' },
  workRowIcon: { fontSize: 22 },
  workAddButton: {
    marginTop: 12,
    backgroundColor: '#F6DCC4',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#CC8259',
  },
  workAddButtonText: { color: '#8A4B2E', fontSize: 24, fontWeight: '700' },
  workNameInput: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    fontSize: 26,
    color: '#3E362D',
    marginTop: 4,
  },
  workNameModalButtonsRow: { flexDirection: 'row', gap: 10, marginTop: 16, justifyContent: 'flex-end' },
  openListButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#E8DCC8',
  },
  openListButtonText: { fontSize: 22, fontWeight: '600', color: '#8A4B2E' },
  title: { fontSize: 39, fontWeight: '700', color: '#3E362D', flexShrink: 1 },
  label: { fontSize: 28, fontWeight: '600', color: '#9C8F7E', marginBottom: 6, marginTop: 10 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  row: { flexDirection: 'row', gap: 12, marginTop: 14 },
  rowItem: { flex: 1 },
  periodRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  periodButton: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
  },
  periodButtonSelected: {
    backgroundColor: '#F6DCC4',
    borderColor: '#CC8259',
  },
  periodButtonText: { fontSize: 22, fontWeight: '600', color: '#9C8F7E' },
  periodButtonTextSelected: { color: '#8A4B2E' },
  pickerButton: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    marginTop: 8,
    alignItems: 'center',
  },
  pickerButtonText: { fontSize: 31, color: '#3E362D' },
  inlinePickerWrap: {
    backgroundColor: '#fff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    marginTop: 8,
    overflow: 'hidden',
  },
  inlinePickerDoneButton: {
    alignItems: 'center',
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#E8DCC8',
    backgroundColor: '#FBF6F0',
  },
  inlinePickerDoneText: { fontSize: 24, fontWeight: '700', color: '#8A4B2E' },
  calendarWrap: { padding: 14 },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  calendarNavButton: { paddingHorizontal: 10, paddingVertical: 6 },
  calendarNavText: { fontSize: 24, fontWeight: '700', color: '#8A4B2E' },
  calendarHeaderText: { fontSize: 26, fontWeight: '700', color: '#3E362D' },
  calendarYearInputRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  calendarYearInput: {
    fontSize: 24,
    fontWeight: '700',
    color: '#3E362D',
    borderWidth: 1,
    borderColor: '#CC8259',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    minWidth: 70,
    textAlign: 'center',
    backgroundColor: '#fff',
  },
  calendarYearGoButton: {
    backgroundColor: '#F6DCC4',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: '#CC8259',
  },
  calendarYearGoButtonText: { fontSize: 18, fontWeight: '700', color: '#8A4B2E' },
  calendarWeekRow: { flexDirection: 'row', marginBottom: 4 },
  calendarWeekDayText: { flex: 1, textAlign: 'center', fontSize: 20, fontWeight: '600', color: '#9C8F7E' },
  calendarSatText: { color: '#4E7FC7' },
  calendarSunText: { color: '#C75B4E' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarCell: { width: `${100 / 7}%`, aspectRatio: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 2, position: 'relative' },
  calendarDayCircle: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  calendarDayCircleSelected: { backgroundColor: '#CC8259' },
  calendarDayText: { fontSize: 20, color: '#3E362D' },
  calendarDayTextMuted: { color: '#D8CBB8' },
  calendarDayTextSelected: { color: '#fff', fontWeight: '700' },
  calendarDayTextToday: { fontWeight: '700', textDecorationLine: 'underline' },
  calendarDot: {
    position: 'absolute',
    bottom: 3,
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#CC8259',
  },
  calendarDotMuted: { backgroundColor: '#E8DCC8' },
  calendarDotSelected: { backgroundColor: '#8A4B2E' },
  timeWrap: { padding: 14 },
  timeInputRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  timeTextInput: {
    fontSize: 30,
    fontWeight: '700',
    color: '#3E362D',
    borderWidth: 1,
    borderColor: '#CC8259',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 70,
    textAlign: 'center',
    backgroundColor: '#fff',
  },
  timeColon: { fontSize: 30, fontWeight: '700', color: '#3E362D', paddingBottom: 10 },
  weatherRow: { marginTop: 14 },
  weatherRowContent: { flexDirection: 'row', gap: 8, paddingRight: 6, paddingVertical: 2 },
  weatherButton: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#E8DCC8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  weatherButtonSelected: {
    backgroundColor: '#F6DCC4',
    borderColor: '#CC8259',
  },
  weatherEmoji: { fontSize: 22 },
  input: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    minHeight: 180,
    maxHeight: 340,
    fontSize: 30,
    color: '#3E362D',
    textAlignVertical: 'top',
  },
  placeWrap: { marginTop: 14 },
  placeInput: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    fontSize: 30,
    color: '#3E362D',
  },
  contentWrap: { marginTop: 14 },
  saveRow: { flexDirection: 'row', gap: 10, marginTop: 16 },
  addButton: {
    flex: 1,
    backgroundColor: '#F6DCC4',
    borderRadius: 10,
    padding: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#CC8259',
  },
  addButtonText: { color: '#8A4B2E', fontSize: 31, fontWeight: '700' },
  cancelEditButton: {
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E8DCC8',
    backgroundColor: '#fff',
  },
  cancelEditButtonText: { color: '#9C8F7E', fontSize: 28, fontWeight: '600' },
  drawerOverlayWrap: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  drawerBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(62, 54, 45, 0.35)',
  },
  drawerPanel: {
    height: '100%',
    backgroundColor: '#FBF6F0',
    overflow: 'hidden',
  },
  drawerHeaderBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    // paddingTop은 실제 렌더링 시 insets.top 기반 인라인 값으로 덮어씀 (기기별 안전영역 반영)
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E8DCC8',
    backgroundColor: '#FFFDFA',
  },
  drawerTitle: { fontSize: 30, fontWeight: '700', color: '#3E362D' },
  drawerCloseText: { fontSize: 24, fontWeight: '600', color: '#9C8F7E' },
  drawerListHeader: { padding: 16, paddingBottom: 4 },
  drawerTabRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  drawerTabButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    flexShrink: 1,
    maxWidth: '100%',
  },
  drawerTabButtonActive: {
    backgroundColor: '#F6DCC4',
    borderColor: '#CC8259',
  },
  drawerTabButtonText: { fontSize: 22, fontWeight: '600', color: '#3E362D' },
  drawerTabButtonTextActive: { color: '#8A4B2E' },
  drawerSummaryText: { fontSize: 22, color: '#9C8F7E', flexShrink: 1, marginRight: 8 },
  selectModeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
    gap: 8,
  },
  monthFilterButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    flexShrink: 1,
    maxWidth: 220,
  },
  monthFilterButtonText: { fontSize: 22, fontWeight: '600', color: '#3E362D' },
  // 시간/선택 버튼을 감싸는 그룹. 이 View가 있어야 selectModeRow 입장에서 자식이
  // "요약 텍스트"와 "버튼 그룹" 단 2개가 되어, 두 버튼 사이가 벌어지지 않는다.
  selectButtonGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  // 시계 이모지 하나만 담는 작은 버튼. "시간" 글자 없이 아이콘만 쓰므로 폭이 작아도
  // 세로로 줄바꿈될 글자 자체가 없어(이모지 1개는 줄바꿈 대상이 아님) 별도 줄 분리
  // 없이도 안전하다.
  timeToggleButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    minWidth: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectModeButton: {
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#E8DCC8',
    // minWidth로 하한선을 정해두면, 요약 텍스트가 길어져 줄 폭이 좁아져도(작은 화면,
    // 긴 필터 라벨 등) "선택"/"취소" 텍스트가 이 폭 아래로 눌리지 않는다 — 짧은
    // 라벨이 한 글자씩 세로로 줄바꿈되던 근본 원인을 원천 차단.
    minWidth: 56,
    alignItems: 'center',
    flexShrink: 0,
  },
  selectModeButtonActive: {
    backgroundColor: '#F6DCC4',
    borderColor: '#CC8259',
  },
  selectModeButtonText: { fontSize: 22, fontWeight: '600', color: '#3E362D' },
  selectModeButtonTextActive: { color: '#8A4B2E' },
  selectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 10,
    backgroundColor: '#fff',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#E8DCC8',
  },
  selectCountText: { fontSize: 22, fontWeight: '600', color: '#3E362D', flexShrink: 1 },
  selectDeleteButton: {
    backgroundColor: '#F6DCDC',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#D98080',
  },
  selectDeleteButtonDisabled: { opacity: 0.4 },
  selectDeleteButtonText: { fontSize: 22, fontWeight: '700', color: '#B23B3B' },
  emptyText: { fontSize: 29, textAlign: 'center', color: '#B0A38F', marginTop: 20 },
  // 하루 안에 기록이 여러 개일 때, 세로 점선/점으로 이어줘서 "이 날의 흐름"이
  // 한눈에 보이게 하는 타임라인 레일
  cardWrap: {
    marginHorizontal: 20,
    marginTop: 10,
  },
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#EFE4D3',
  },
  cardEditing: {
    borderColor: '#CC8259',
    borderWidth: 2,
    backgroundColor: '#FFFBF5',
  },
  cardSelected: {
    borderColor: '#CC8259',
    borderWidth: 2,
    backgroundColor: '#FFF6EC',
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  // 장소가 카드에서 가장 먼저 눈에 들어와야 하므로, 본문보다 확실히 크고
  // 진한 포인트 색을 써서 다른 요소들과 대비되게 한다.
  cardPlace: { flex: 1, fontSize: 31, fontWeight: '800', color: '#8A4B2E', letterSpacing: 0.2 },
  cardExpandChevron: { fontSize: 20, color: '#B0A38F', marginLeft: 2 },
  // 평소엔 존재감 없이 묻혀 있다가, 궁금할 때만 누르는 작은 시계 아이콘
  cardTimeToggle: { fontSize: 20, opacity: 0.45 },
  // 카드 본문과는 분리된, 카드 위에 붙는 탭 형태. 평소엔 렌더링 자체가 안 되다가 열었을 때만 나타남
  cardTimeBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#F6DCC4',
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    paddingHorizontal: 15,
    paddingVertical: 7,
    marginLeft: 10,
  },
  cardTimeBadgeText: { fontSize: 26, fontWeight: '700', color: '#8A4B2E' },
  cardWeather: { fontSize: 30 },
  cardTime: { fontSize: 28, color: '#9C8F7E', marginTop: 6 },
  // 장소보다는 한 단계 눌러줘서(크기/색 대비) 장소가 더 도드라져 보이게 함
  cardContent: { fontSize: 28, color: '#6B6155', marginTop: 8, lineHeight: 34 },
  sectionHeader: {
    backgroundColor: '#FBF6F0',
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 8,
  },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 3 },
  sectionHeaderAccent: { width: 4, height: 18, borderRadius: 2, backgroundColor: '#CC8259' },
  sectionHeaderAccentWeekend: { backgroundColor: '#C1554A' },
  sectionHeaderText: { fontSize: 26, fontWeight: '700', color: '#9C8F7E' },
  sectionHeaderTextWeekend: { color: '#C1554A' },
  sectionHeaderBadge: { fontSize: 22, fontWeight: '700', color: '#CC8259' },
  selectCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: '#CC8259',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCircleChecked: { backgroundColor: '#CC8259' },
  selectCircleCheck: { color: '#fff', fontSize: 16, fontWeight: '700' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(62, 54, 45, 0.35)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalContent: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '70%',
    backgroundColor: '#FFFDFA',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E8DCC8',
  },
  modalTitle: { fontSize: 28, fontWeight: '700', color: '#3E362D', marginBottom: 10 },
  modalOption: {
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  modalOptionText: { fontSize: 26, color: '#4A4038' },
  modalOptionTextSelected: { color: '#8A4B2E', fontWeight: '700' },
  modalEmptyText: { fontSize: 24, color: '#B0A38F', textAlign: 'center', paddingVertical: 12 },
  toastWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 40,
    alignItems: 'center',
  },
  toastBubble: {
    backgroundColor: 'rgba(62, 54, 45, 0.92)',
    borderRadius: 24,
    paddingVertical: 12,
    paddingHorizontal: 22,
  },
  toastText: { color: '#FFFDFA', fontSize: 24, fontWeight: '600' },
});