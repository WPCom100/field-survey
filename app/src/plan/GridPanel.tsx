/**
 * Grid calibration panel (T45, Phase 3 §3.2 "Grid calibration sheet"), in the plan's side panel:
 * the sheet's grid sets (name and Drawing Position prefix editable, D47; mode and residual),
 * "Test: tap a point" (the plan shows what Drawing Position a tap reads as), and the manual
 * fallback — tap three bubbles on the plan, say which label each is (pre-filled from the printed
 * label under the tap), Finish → a `manual` set. Once two taps fix an axis the plan rings, dashed,
 * the bubbles the set would claim (T96), so a wrong tap or label shows before Finish. The plan screen owns the taps (they come from
 * the PDF view) and saves `sheet.grid_sets` as one op; this component is the form.
 *
 * Selecting a set (T203, D300 (2), D305): a tap on a set's row selects it and the plan draws its
 * lines in the accent with their labels, the other sets faded; a tap on one of its lines or bubbles
 * on the plan selects the row and scrolls the list to it; the same tap again clears; one at a time.
 * Save and Remove stay on each row and act on that set, as before.
 */

import { labelKind, type GridSet, type GridTap } from '@field-survey/core';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { PanelHeader } from '../ui/PanelHeader';
import { color, font, hit, radius, space } from '../ui/tokens';
import { GRID_SELECTED_COLOR, GRID_SET_COLORS } from './drawLayers';
import type { GridSelection } from './gridSelect';

export type GridPanelMode = 'idle' | 'test' | 'calibrate';

export type GridPanelProps = {
  levelCode: string;
  sets: readonly GridSet[];
  canEdit: boolean;
  mode: GridPanelMode;
  /** What the last test tap read as (null = tapped off every grid). */
  testResult: { text: string | null } | null;
  taps: readonly GridTap[];
  /** A calibration tap waiting for its label; `suggestion` is the printed label under it. */
  pending: { x: number; y: number; suggestion: string | null } | null;
  error: string | null;
  /** The set selected here or on the plan (T203); null = none. */
  selected: GridSelection;
  /** A tap on a set's row: selects it, or clears it when it is the selected one. */
  onSelect: (index: number) => void;
  onTest: () => void;
  onStartCalibrate: () => void;
  onCancelCalibrate: () => void;
  onLabelPending: (label: string) => void;
  onDropPending: () => void;
  onUndoTap: () => void;
  onFinishCalibrate: (name: string, prefix: string) => void;
  onRename: (index: number, name: string, prefix: string) => void;
  onRemove: (index: number) => void;
  onClose: () => void;
};

export function GridPanel(props: GridPanelProps) {
  const { sets, mode, taps, pending } = props;
  const [newName, setNewName] = useState('');
  const [newPrefix, setNewPrefix] = useState('');
  const [label, setLabel] = useState('');
  const pendingKey = pending ? `${pending.x},${pending.y}` : '';
  const [labelFor, setLabelFor] = useState('');
  if (pendingKey !== labelFor) {
    setLabelFor(pendingKey);
    setLabel(pending?.suggestion ?? '');
  }
  const alpha = taps.filter((t) => labelKind(t.label) === 'alpha').length;
  const nums = taps.filter((t) => labelKind(t.label) === 'num').length;
  const canFinish = taps.length >= 3 && alpha >= 1 && nums >= 1 && (alpha >= 2 || nums >= 2);
  // a set picked on the plan: the list scrolls to its row (a row tap leaves the list where it is)
  const scroll = useRef<ScrollView>(null);
  const rowY = useRef<Map<number, number>>(new Map());
  const selected = props.selected;
  useEffect(() => {
    if (!selected || selected.from !== 'plan') return;
    const y = rowY.current.get(selected.index);
    if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - space.sm), animated: true });
  }, [selected]);

  return (
    <View style={styles.root}>
      <View style={styles.head}>
        {/* closes to the plan's panel: × at the top right (D280 (5), T191; was "◀ Back") */}
        <PanelHeader title={`Grid calibration — ${props.levelCode}`} close={{ onPress: props.onClose, testID: 'grid.close' }} />
      </View>
      <ScrollView ref={scroll} style={styles.flex} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {props.error ? <Text style={styles.error}>{props.error}</Text> : null}

        <Text style={styles.label}>Grid sets</Text>
        {sets.length === 0 ? <Text style={styles.muted}>No grid on this sheet yet.</Text> : <Text style={styles.muted}>Tap a set, or one of its lines on the plan, to highlight it.</Text>}
        {sets.map((gs, i) => (
          <SetRow
            key={`${i}:${gs.name}`}
            index={i}
            set={gs}
            canEdit={props.canEdit}
            selected={selected?.index === i}
            onSelect={props.onSelect}
            onLayoutY={(y) => rowY.current.set(i, y)}
            onRename={props.onRename}
            onRemove={props.onRemove}
          />
        ))}

        <Text style={styles.label}>Test</Text>
        <Pressable style={[styles.btn, mode === 'test' && styles.btnOn]} onPress={props.onTest}>
          <Text style={[styles.btnText, mode === 'test' && styles.btnTextOn]}>{mode === 'test' ? 'Stop testing' : 'Test a point'}</Text>
        </Pressable>
        {props.testResult ? <Text style={styles.result}>{props.testResult.text ?? 'Off every grid on this sheet'}</Text> : null}

        <Text style={styles.label}>Calibrate by hand</Text>
        {mode !== 'calibrate' ? (
          <>
            <Pressable style={[styles.btn, !props.canEdit && styles.btnOff]} onPress={props.onStartCalibrate} disabled={!props.canEdit}>
              <Text style={styles.btnText}>Recalibrate: tap three bubbles</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.muted}>
              {taps.length} of 3 bubbles tapped{alpha || nums ? ` (${alpha} letter${alpha === 1 ? '' : 's'}, ${nums} number${nums === 1 ? '' : 's'})` : ''}.
            </Text>
            {taps.map((t, i) => (
              <Text key={i} style={styles.tap}>
                {i + 1}. {t.label} at {Math.round(t.x)}, {Math.round(t.y)}
              </Text>
            ))}
            {pending ? (
              <View style={styles.pending}>
                <Text style={styles.muted}>Which bubble is at {Math.round(pending.x)}, {Math.round(pending.y)}?{pending.suggestion ? ` Printed there: ${pending.suggestion}` : ''}</Text>
                <View style={styles.row}>
                  <TextInput
                    style={styles.input}
                    value={label}
                    onChangeText={setLabel}
                    placeholder="A, H, 9, C., 13.5…"
                    placeholderTextColor={color.text3}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    autoFocus
                    onSubmitEditing={() => label.trim() && props.onLabelPending(label.trim())}
                  />
                  <Pressable style={[styles.btn, !label.trim() && styles.btnOff]} disabled={!label.trim()} onPress={() => props.onLabelPending(label.trim())}>
                    <Text style={styles.btnText}>Use</Text>
                  </Pressable>
                  <Pressable style={styles.btnPlain} onPress={props.onDropPending}>
                    <Text style={styles.btnPlainText}>Drop</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
            <Text style={styles.label}>New set</Text>
            <TextInput style={styles.input} value={newName} onChangeText={setNewName} placeholder="Name (optional)" placeholderTextColor={color.text3} />
            <TextInput style={styles.input} value={newPrefix} onChangeText={setNewPrefix} placeholder="Drawing Position prefix" placeholderTextColor={color.text3} autoCapitalize="characters" autoCorrect={false} />
            <View style={styles.row}>
              <Pressable style={[styles.btn, !canFinish && styles.btnOff]} disabled={!canFinish} onPress={() => props.onFinishCalibrate(newName.trim(), newPrefix.trim())}>
                <Text style={styles.btnText}>Finish</Text>
              </Pressable>
              <Pressable style={styles.btnPlain} onPress={props.onUndoTap} disabled={taps.length === 0}>
                <Text style={[styles.btnPlainText, taps.length === 0 && styles.disabled]}>Undo tap</Text>
              </Pressable>
              <Pressable style={styles.btnPlain} onPress={props.onCancelCalibrate}>
                <Text style={styles.btnPlainText}>Cancel</Text>
              </Pressable>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

function SetRow({
  index,
  set,
  canEdit,
  selected,
  onSelect,
  onLayoutY,
  onRename,
  onRemove,
}: {
  index: number;
  set: GridSet;
  canEdit: boolean;
  selected: boolean;
  onSelect: GridPanelProps['onSelect'];
  onLayoutY: (y: number) => void;
  onRename: GridPanelProps['onRename'];
  onRemove: GridPanelProps['onRemove'];
}) {
  const [name, setName] = useState(set.name);
  const [prefix, setPrefix] = useState(set.prefix);
  const dirty = name.trim() !== set.name || prefix.trim() !== set.prefix;
  const setColor = GRID_SET_COLORS[index % GRID_SET_COLORS.length]!;
  const cols = set.col_labels;
  const rows = set.row_labels;
  const range = (l: typeof cols) => (l.length ? `${l[0]!.label}–${l[l.length - 1]!.label}` : '—');
  return (
    <View style={[styles.set, { borderLeftColor: selected ? GRID_SELECTED_COLOR : setColor }, selected && styles.setOn]} onLayout={(e) => onLayoutY(e.nativeEvent.layout.y)}>
      {/* outside the row's Pressable: iOS folds an accessible Pressable's children into one element */}
      {selected ? (
        <Text testID={`grid.set.${index}.selected`} style={styles.setOnText} onPress={() => onSelect(index)}>
          ◆ Highlighted on the plan · tap again to clear
        </Text>
      ) : null}
      <View style={styles.row}>
        <TextInput style={[styles.input, styles.flex]} value={name} onChangeText={setName} editable={canEdit} placeholder="Name" placeholderTextColor={color.text3} />
        <TextInput style={[styles.input, styles.prefix]} value={prefix} onChangeText={setPrefix} editable={canEdit} placeholder="Prefix" placeholderTextColor={color.text3} autoCapitalize="characters" autoCorrect={false} />
      </View>
      <Pressable
        testID={`grid.set.${index}`}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={`${set.name}${selected ? ', highlighted on the plan' : ''}`}
        onPress={() => onSelect(index)}
        style={styles.setTap}
      >
        <Text style={styles.setLine}>
          {set.mode === 'auto' ? '● auto' : set.mode === 'manual' ? '● manual' : '○ not usable'}
          {set.mode === 'auto' ? ` · residual ${set.residual.toFixed(1)} pt` : ''}
          {set.angle && Math.abs(set.angle) > 2 ? ` · rotated ${set.angle.toFixed(0)}°` : ''}
        </Text>
        <Text style={styles.setLine}>
          columns {range(cols)} ({cols.length}) · rows {range(rows)} ({rows.length}){prefix.trim() ? ` · "${prefix.trim()} Grid …"` : ''}
        </Text>
      </Pressable>
      {canEdit ? (
        <View style={styles.row}>
          <Pressable style={[styles.btnSmall, !dirty && styles.btnOff]} disabled={!dirty} onPress={() => onRename(index, name.trim() || set.name, prefix.trim())}>
            <Text style={styles.btnText}>Save</Text>
          </Pressable>
          <Pressable style={styles.btnPlain} onPress={() => onRemove(index)}>
            <Text style={styles.btnPlainText}>Remove</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  head: { paddingHorizontal: space.md, paddingTop: 10, paddingBottom: space.sm, gap: 3, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.hairline },
  body: { padding: space.md, gap: space.sm, paddingBottom: 40 },
  label: { ...font.captionBold, color: color.text2, marginTop: 6 },
  muted: { ...font.caption, color: color.text3 },
  error: { ...font.caption, color: color.danger },
  result: { ...font.headline, color: color.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  input: { borderWidth: 1, borderColor: color.border, borderRadius: radius.control, paddingHorizontal: space.sm, minHeight: hit.control, ...font.callout, color: color.text, backgroundColor: color.surface, minWidth: 90 },
  prefix: { width: 90 },
  set: { borderLeftWidth: 4, paddingLeft: space.sm, gap: 4, paddingVertical: 4 },
  setLine: { ...font.caption, color: color.text2 },
  setOn: { backgroundColor: color.primaryTint, borderRadius: radius.control },
  setOnText: { ...font.captionBold, color: color.primary },
  setTap: { gap: 4, minHeight: hit.small, justifyContent: 'center' },
  tap: { ...font.caption, color: color.text },
  pending: { gap: 6, padding: space.sm, borderRadius: radius.control, backgroundColor: color.primaryTint },
  btn: { paddingHorizontal: space.md, minHeight: hit.control, justifyContent: 'center', borderRadius: radius.control, backgroundColor: color.primary },
  btnSmall: { paddingHorizontal: 10, minHeight: hit.small, justifyContent: 'center', borderRadius: radius.control, backgroundColor: color.primary },
  btnOn: { backgroundColor: color.primaryPressed },
  btnOff: { opacity: 0.4 },
  btnText: { ...font.calloutBold, color: color.onPrimary },
  btnTextOn: { color: color.onPrimary },
  btnPlain: { paddingHorizontal: 10, minHeight: hit.control, justifyContent: 'center' },
  btnPlainText: { ...font.calloutBold, color: color.primary },
  disabled: { opacity: 0.4 },
});
