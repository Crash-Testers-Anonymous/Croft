/**
 * The small settings schema an overlay declares (see OVERLAY_SETTINGS in registry.ts). The
 * dashboard draws its form from it and the overlays service validates against it.
 */
export type AssetKind = 'image' | 'sound' | 'video';

interface BaseField {
  key: string;
  label: string;
  hint?: string;
}

export type SettingField = BaseField &
  (
    | { type: 'text'; default: string; maxLength?: number }
    | { type: 'number'; default: number; min?: number; max?: number; integer?: boolean }
    /** The default may be a colour of the host's look: `theme:primary`. */
    | { type: 'colour'; default: string }
    | { type: 'choice'; default: string; options: string[] }
    | { type: 'switch'; default: boolean }
    | { type: 'list'; default: string[]; maxItems?: number }
    /** Value is an uploaded asset's file name, or '' for none. */
    | { type: 'file'; default: ''; accept: AssetKind }
  );
