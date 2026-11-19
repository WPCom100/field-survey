/**
 * The punch form (T209, D300 (9), D311): opened by "Make punch item" under a device's Notes on the
 * card or an end's Note in the end editor, inline under the note. Item starts as the note's text
 * (editable; a chip replaces it, as in the draft Edit form), Type and Owner are picked by the
 * person — none preselected — and Save stays off until all three are there. Save writes one
 * ordinary `Open` item in one op group through `makePunchFromNote`; the note is left as it is. The
 * host's `run` shows a refusal. Maestro: `<testID>.item`, `.item.chip.<text>`, `.type.<Type>`,
 * `.owner.<Owner>`, `.save`, `.cancel`; a picked chip reads `✓ <value>`.
 */

import { vocab, type Editor, type Store } from '@field-survey/core';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { Btn, Chip, FormActions, color, fieldStyles, font, hit, radius, space } from '../ui';
import { loadPunchForm, makePunchFromNote, punchFormMissing, type NoteSource, type PunchFormView } from './fromNote';

const CHIPS_SHOWN = 4;

export type PunchFormProps = {
  store: Store;
  source: NoteSource;
  /** The note as typed (the host commits it first): the Item's first text. */
  initialItem: string;
  /** Prefix of the form's test IDs: `card.punchForm`, `end.this.punchForm`. */
  testID: string;
  /** The host's edit runner: true when written, false when refused (the host shows why). */
  run: (fn: (e: Editor) => Promise<unknown>) => Promise<boolean>;
  onClose: () => void;
  /** After Save, before the form closes: the item's text, for the host's "made" line. */
  onMade: (item: string) => void;
};

export function PunchForm(props: PunchFormProps) {
  const { store, source, testID } = props;
  const [view, setView] = useState<PunchFormView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [item, setItem] = useState(props.initialItem);
  const [type, setType] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    loadPunchForm(store, source).then(
      (v) => live && setView(v),
      (e: unknown) => live && setLoadError(String((e as Error)?.message ?? e)),
    );
    return () => {
      live = false;
    };
  }, [store, source.kind, source.id]);

  const input = { item, type, owner };
  const missing = punchFormMissing(input);
  const save = async () => {
    if (missing || busy) return;
    setBusy(true);
    const ok = await props.run((e) => makePunchFromNote(e, source, input));
    setBusy(false);
    if (!ok) return;
    props.onMade(item.trim());
    props.onClose();
  };

  const chips = view ? (more ? view.itemChips : view.itemChips.slice(0, CHIPS_SHOWN)) : [];
  const pick = (label: string, on: boolean) => (on ? `✓ ${label}` : label);
  return (
    <View style={styles.box} testID={testID}>
      <Text style={styles.title}>New punch item</Text>
      <Text style={styles.muted} numberOfLines={2}>
        {loadError ?? (view ? `Linked to ${view.linkLabel} · Open` : 'Linked to …')}
      </Text>

      <Text style={styles.label}>Item</Text>
      <TextInput
        style={[styles.input, styles.multi]}
        value={item}
        onChangeText={setItem}
        placeholder="Item"
        placeholderTextColor={color.text3}
        multiline
        submitBehavior="blurAndSubmit"
        returnKeyType="done"
        testID={`${testID}.item`}
      />
      {chips.length ? (
        <View style={styles.rowWrap}>
          {chips.map((c) => (
            <Chip key={c} label={c} small selected={item === c} style={styles.phrase} onPress={() => setItem(c)} testID={`${testID}.item.chip.${c}`} />
          ))}
          {view!.itemChips.length > CHIPS_SHOWN ? <Chip label={more ? 'less ▴' : `more (${view!.itemChips.length - CHIPS_SHOWN}) ▾`} small onPress={() => setMore((m) => !m)} /> : null}
        </View>
      ) : null}

      <Text style={styles.label}>Type</Text>
      <View style={styles.rowWrap}>
        {(view?.types ?? vocab.PUNCH_TYPE).map((t) => (
          <Chip key={t} label={t} small selected={type === t} accessibilityLabel={pick(t, type === t)} onPress={() => setType(t)} testID={`${testID}.type.${t}`} />
        ))}
      </View>

      <Text style={styles.label}>Owner</Text>
      <View style={styles.rowWrap}>
        {(view?.owners ?? vocab.OWNER).map((o) => (
          <Chip key={o} label={o} small selected={owner === o} accessibilityLabel={pick(o, owner === o)} onPress={() => setOwner(o)} testID={`${testID}.owner.${o}`} />
        ))}
      </View>

      {missing ? <Text style={styles.muted}>{missing}</Text> : null}
      <FormActions>
        <Btn title="Cancel" small disabled={busy} onPress={props.onClose} testID={`${testID}.cancel`} />
        <Btn title="Save item" kind="primary" small loading={busy} disabled={!!missing || !!loadError} onPress={() => void save()} testID={`${testID}.save`} />
      </FormActions>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6, marginTop: space.xs, padding: 10, borderRadius: radius.card, borderWidth: 1, borderColor: color.primary, backgroundColor: color.primaryTint },
  title: { ...font.calloutBold, color: color.text },
  muted: { ...font.caption, color: color.text2 },
  label: { ...font.captionBold, color: color.text2, marginTop: space.xs },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  // the panel is 287 pt in portrait: 15-pt boxes, as the end editor's
  input: { ...fieldStyles.input, minHeight: hit.small, paddingHorizontal: space.sm, paddingVertical: 6, ...font.callout, backgroundColor: color.surface },
  multi: { minHeight: 48, textAlignVertical: 'top' },
  phrase: { maxWidth: '100%' },
});
