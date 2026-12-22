import React from 'react';
import { AlertTriangle } from 'lucide-react';

export function Toggle(props: {
  title: string;
  help?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  risk?: boolean;
}) {
  const { title, help, checked, onChange, disabled, risk } = props;
  return (
    <label className={'row toggle-row' + (risk ? ' risk' : '') + (checked ? ' is-on' : '')}>
      <span className="rowtext">
        <span className="toggle-title-line">
          <strong>{title}</strong>
          {risk ? (
            <span className="risk-pill">
              <AlertTriangle size={12} aria-hidden="true" /> 需谨慎
            </span>
          ) : null}
        </span>
        {help ? <small>{help}</small> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={!!checked}
        disabled={!!disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
