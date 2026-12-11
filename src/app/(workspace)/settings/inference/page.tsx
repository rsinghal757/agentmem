import { InferenceSettingsPanel } from "@/components/settings/InferenceSettingsPanel";
import { SettingsNav } from "@/components/settings/SettingsNav";

export default function InferenceSettingsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[var(--measure)] px-6 py-10 sm:px-10">
        <p className="eyebrow">Settings</p>
        <SettingsNav />
        <div className="mt-4">
          <InferenceSettingsPanel embedded />
        </div>
      </div>
    </div>
  );
}