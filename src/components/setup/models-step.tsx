"use client";

import { useId, useState, useTransition } from "react";
import { saveModels } from "@/app/(app)/home/actions";
import {
  findModel,
  MODELS,
  type ModelId,
  PROVIDERS,
  type Provider,
  providersFor,
  type SavedKey,
  type SetupState,
} from "@/lib/models";
import { Brand } from "./brand";
import { KeyForm } from "./key-form";
import { type Option, Select } from "./select";
import { StepError } from "./step-error";

type Keys = SetupState["keys"];
function modelOptions(keys: Keys): Option[] {
  return MODELS.filter((model) => model.provider !== "google").map((model) => {
    // Once a key is saved we know which models it can use, unless the model was added to
    // Rox after the key was checked: then its list never had the chance to include it.
    const key = keys[model.provider];
    const added = "addedAt" in model ? model.addedAt : undefined;
    const checkedBefore = key && added ? key.savedAt < added : false;
    const blocked =
      key !== undefined && !checkedBefore && !key.models.includes(model.id);
    return {
      value: model.id,
      label: model.label,
      group: PROVIDERS[model.provider].name,
      icon: <Brand id={model.provider} size={18} />,
      disabled: blocked,
      hint: blocked
        ? "Not on your key"
        : "tag" in model
          ? model.tag
          : undefined,
    };
  });
}

function Row({
  label,
  help,
  children,
}: {
  label: string;
  help: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid items-center gap-x-6 gap-y-1.5 py-2 sm:grid-cols-[minmax(0,1fr)_256px]">
      <div>
        <p className="text-[13px] font-medium text-ink">{label}</p>
        <p className="text-[13px] text-ink-muted">{help}</p>
      </div>
      {children}
    </div>
  );
}

function KeyRow({
  provider,
  saved,
  optional,
  onSaved,
}: {
  provider: Provider;
  saved: SavedKey | undefined;
  optional: boolean;
  onSaved: (key: SavedKey) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const { name } = PROVIDERS[provider];
  const showField = editing || (!saved && !optional);

  return (
    <div className="py-2">
      <div className="flex min-h-8 items-center gap-2.5">
        <Brand id={provider} size={20} />
        <label
          htmlFor={id}
          className="text-[13px] font-medium text-ink"
        >{`${name} API key`}</label>
        {!showField && (
          <span className="ml-auto flex shrink-0 items-center gap-3 text-[13px] text-ink-muted">
            <span className={saved ? "" : "hidden sm:inline"}>
              {saved ? `Ends in ${saved.last4}` : "Not needed"}
            </span>
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="btn btn-secondary h-7 px-2.5"
            >
              {saved ? "Replace" : "Use my own"}
            </button>
          </span>
        )}
      </div>
      <KeyForm
        id={id}
        provider={provider}
        open={showField}
        onSaved={(key) => {
          setEditing(false);
          onSaved(key);
        }}
        onCancel={saved || optional ? () => setEditing(false) : undefined}
      />
    </div>
  );
}

export function ModelsStep({
  state,
  isJudge,
  onKeys,
  onSaved,
}: {
  state: SetupState;
  isJudge: boolean;
  onKeys: (keys: Keys) => void;
  onSaved: (choice: { orchestrator: ModelId; subagent: ModelId }) => void;
}) {
  const [orchestrator, setOrchestrator] = useState(state.orchestrator);
  const [subagent, setSubagent] = useState(state.subagent);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const options = modelOptions(state.keys);
  const providers = providersFor(orchestrator, subagent);
  const chosen = orchestrator !== null && subagent !== null;
  const missing = isJudge ? [] : providers.filter((p) => !state.keys[p]);

  function save() {
    if (!orchestrator || !subagent) return;
    setError(null);
    startSaving(async () => {
      const result = await saveModels(orchestrator, subagent);
      if (result.ok) onSaved({ orchestrator, subagent });
      else setError(result.error);
    });
  }

  return (
    <>
      <Row
        label="Brain agent"
        help="Talks with you, plans the run and reports back"
      >
        <Select
          label="Brain agent model"
          value={orchestrator}
          onChange={(value) => setOrchestrator(findModel(value)?.id ?? null)}
          placeholder="Select a model"
          options={options}
        />
      </Row>
      <Row
        label="Sub agents"
        help="Investigator, engineer and reviewer: they do the work, not the talking"
      >
        <Select
          label="Sub agent model"
          value={subagent}
          onChange={(value) => setSubagent(findModel(value)?.id ?? null)}
          placeholder="Select a model"
          options={options}
        />
      </Row>

      <div className="reveal" data-open={chosen} inert={!chosen}>
        <div>
          <div className="mt-2 border-t border-ink/20 pt-2">
            {providers.map((provider) => (
              <KeyRow
                key={provider}
                provider={provider}
                saved={state.keys[provider]}
                optional={isJudge}
                onSaved={(key) => onKeys({ ...state.keys, [provider]: key })}
              />
            ))}
            <p className="py-1 text-[13px] text-ink-muted">
              {isJudge
                ? "Quick Demo Mode does not ask for a key."
                : "Keys are checked with the provider, then stored encrypted."}
            </p>
          </div>

          <div className="flex items-center gap-3 pb-1 pt-3">
            <button
              type="button"
              onClick={save}
              disabled={missing.length > 0 || saving}
              className="btn btn-primary"
            >
              {saving ? "Saving" : "Save models"}
            </button>
            {missing.length > 0 && (
              <p className="text-[13px] text-ink-muted">
                Add your {missing.map((p) => PROVIDERS[p].name).join(" and ")}{" "}
                key to continue.
              </p>
            )}
          </div>
        </div>
      </div>
      <StepError message={error} />
    </>
  );
}
