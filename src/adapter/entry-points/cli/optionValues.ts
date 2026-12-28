export const parseBooleanOptionValue = (
  optionName: string,
  value: string | boolean,
): boolean => {
  if (value === true) {
    return true;
  }
  if (typeof value !== 'string') {
    throw new Error(`Invalid value for ${optionName}: ${value}`);
  }
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }
  throw new Error(`Invalid value for ${optionName}: ${value}`);
};

export const parseNonNegativeIntegerOptionValue = (
  optionName: string,
  value: string | boolean,
): number => {
  if (
    value === true ||
    typeof value !== 'string' ||
    !/^\d+$/.test(value.trim())
  ) {
    throw new Error(`Invalid value for ${optionName}: ${value}`);
  }
  const normalized = value.trim();
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid value for ${optionName}: ${value}`);
  }
  return parsed;
};
