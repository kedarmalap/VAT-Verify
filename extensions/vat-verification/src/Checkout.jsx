import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useRef, useState} from 'preact/hooks';
import {
  useBuyerJourneyIntercept,
  useExtensionCapability,
} from '@shopify/ui-extensions/checkout/preact';
import {
  checkVAT,
  austria, belgium, bulgaria, croatia, cyprus, czechRepublic, denmark,
  estonia, finland, france, germany, greece, hungary, ireland, italy,
  latvia, lithuania, luxembourg, malta, netherlands, poland, portugal,
  romania, slovakiaRepublic, slovenia, spain, sweden,
  unitedKingdom, switzerland, norway,
} from 'jsvat';

// Format and check-digit rules per country (jsvat). Only the countries we
// accept are imported, to keep the checkout bundle small.
const LOCAL_RULES = [
  austria, belgium, bulgaria, croatia, cyprus, czechRepublic, denmark,
  estonia, finland, france, germany, greece, hungary, ireland, italy,
  latvia, lithuania, luxembourg, malta, netherlands, poland, portugal,
  romania, slovakiaRepublic, slovenia, spain, sweden,
  unitedKingdom, switzerland, norway,
];

const VAT_METAFIELD_NAMESPACE = '$app:vat-verify';
const VAT_NUMBER_KEY = 'vat_number';
const VAT_STATUS_KEY = 'vat_status';
const VAT_API_URL = 'https://api.vatcomply.com/vat';
const VAT_REQUEST_TIMEOUT_MS = 8000;

// Countries covered by the EU VIES registry (EL = Greece, XI = Northern Ireland).
const VIES_COUNTRY_CODES = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR',
  'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO',
  'SE', 'SI', 'SK', 'XI',
]);

// Status values saved on the cart (copied to the order):
//   verified   - confirmed valid by the VIES registry
//   unverified - could not be checked (registry down or non-EU number);
//                checkout is allowed and the merchant checks it manually
const STATUS = {
  idle: 'idle',
  valid: 'valid',
  invalid: 'invalid',
  unverified: 'unverified',
};

export default function extension() {
  render(<Extension />, document.body);
}

/** Keeps letters and digits only: "BE 0123.456.789" -> "BE0123456789". */
function normalizeVatNumber(value) {
  return String(value ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase();
}

function getCountryCode(normalizedVat) {
  const prefix = normalizedVat.slice(0, 2);
  return /^[A-Z]{2}$/.test(prefix) ? prefix : '';
}

/**
 * Offline format + check-digit test, run before any network call.
 * Returns 'pass', 'fail' or 'unknown' (no local rules for this country).
 * A 'pass' only means the number is well-formed, never that it is registered:
 * VIES stays the source of truth.
 */
function localCheck(normalizedVat) {
  // Northern Ireland (XI) numbers follow the UK format, which jsvat knows as GB.
  const value = normalizedVat.startsWith('XI') ? `GB${normalizedVat.slice(2)}` : normalizedVat;

  try {
    const result = checkVAT(value, LOCAL_RULES);
    if (!result.isSupportedCountry) return 'unknown';
    return result.isValid ? 'pass' : 'fail';
  } catch {
    return 'unknown';
  }
}

/** Matches "$app:vat-verify" as well as its resolved "app--<id>--vat-verify" form. */
function isOwnMetafield(metafield, key) {
  if (!metafield || metafield.key !== key) return false;
  const namespace = String(metafield.namespace ?? '');
  return namespace === VAT_METAFIELD_NAMESPACE || namespace.endsWith('vat-verify');
}

/** Restores a number that was already saved on the cart (e.g. after a page reload). */
function readSavedVat() {
  const metafields = shopify.metafields?.value ?? [];
  const number = metafields.find((m) => isOwnMetafield(m, VAT_NUMBER_KEY))?.value;
  const status = metafields.find((m) => isOwnMetafield(m, VAT_STATUS_KEY))?.value;

  if (!number) {
    return {number: '', status: STATUS.idle};
  }

  return {
    number: normalizeVatNumber(number),
    status: status === 'unverified' ? STATUS.unverified : STATUS.valid,
  };
}

function Extension() {
  const editorType = shopify.extension.editor?.type;
  const isInEditor = Boolean(editorType);
  const blockProgressGranted = useExtensionCapability('block_progress');
  const canSetCartMetafields =
    shopify.instructions.value.metafields.canSetCartMetafields;

  const [saved] = useState(readSavedVat);
  const [vatNumber, setVatNumber] = useState(saved.number);
  // The normalized number the current status applies to.
  const [checkedVatNumber, setCheckedVatNumber] = useState(saved.number);
  const [validationStatus, setValidationStatus] = useState(saved.status);
  const [companyName, setCompanyName] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  // Increments on every request and every edit, so a late response for an
  // older value never overwrites what the buyer has typed since.
  const requestId = useRef(0);

  useBuyerJourneyIntercept(({canBlockProgress}) => {
    if (!canBlockProgress || !shouldBlockCheckout()) {
      return {behavior: 'allow'};
    }

    return {
      behavior: 'block',
      reason: shopify.i18n.translate('vatBlockReason'),
      perform: (result) => {
        if (result.behavior === 'block') {
          // Keep a more specific error (e.g. wrong format) if one is showing.
          setFieldError((current) =>
            current ||
            (validationStatus === STATUS.invalid
              ? shopify.i18n.translate('vatInvalid')
              : shopify.i18n.translate('vatValidationRequired')),
          );
        }
      },
    };
  });

  const isCurrent = normalizeVatNumber(vatNumber) === checkedVatNumber;

  return (
    <s-stack gap="base">
      {isInEditor && !blockProgressGranted ? (
        <s-banner tone="warning" heading={shopify.i18n.translate('vatVerificationHeading')}>
          {shopify.i18n.translate('blockProgressNotEnabled')}
        </s-banner>
      ) : null}

      {isInEditor && !canSetCartMetafields ? (
        <s-banner tone="warning" heading={shopify.i18n.translate('vatVerificationHeading')}>
          {shopify.i18n.translate('metafieldChangesAreNotSupported')}
        </s-banner>
      ) : null}

      <s-grid gridTemplateColumns="1fr auto" gap="small" alignItems="start">
        <s-text-field
          label={shopify.i18n.translate('vatNumberLabel')}
          placeholder={shopify.i18n.translate('vatNumberPlaceholder')}
          name="vatNumber"
          value={vatNumber}
          error={fieldError}
          onInput={onVatInput}
        />

        <s-button
          type="button"
          variant="secondary"
          loading={isValidating}
          disabled={isValidating || !normalizeVatNumber(vatNumber)}
          onClick={validateVat}
        >
          {shopify.i18n.translate('validateVatButton')}
        </s-button>
      </s-grid>

      {validationStatus === STATUS.valid && isCurrent ? (
        <s-banner tone="success" heading={shopify.i18n.translate('vatVerifiedHeading')}>
          {companyName
            ? shopify.i18n.translate('vatVerifiedForCompany', {company: companyName})
            : shopify.i18n.translate('vatVerifiedSuccess')}
        </s-banner>
      ) : null}

      {validationStatus === STATUS.unverified && isCurrent ? (
        <s-banner tone="warning" heading={shopify.i18n.translate('vatUnverifiedHeading')}>
          {shopify.i18n.translate('vatUnverifiedMessage')}
        </s-banner>
      ) : null}
    </s-stack>
  );

  /**
   * Checkout is blocked only when a number is entered that was not checked
   * yet, or was checked and found invalid. Verified and "could not be checked"
   * numbers may continue, so a VIES outage never stops a sale.
   */
  function shouldBlockCheckout() {
    const normalizedVat = normalizeVatNumber(vatNumber);
    if (!normalizedVat) return false;
    if (normalizedVat !== checkedVatNumber) return true;
    return validationStatus !== STATUS.valid && validationStatus !== STATUS.unverified;
  }

  function resetValidation() {
    requestId.current += 1;
    setIsValidating(false);
    setValidationStatus(STATUS.idle);
    setCheckedVatNumber('');
    setCompanyName('');
  }

  function onVatInput(event) {
    const nextValue = event.currentTarget.value;
    setVatNumber(nextValue);
    setFieldError('');

    const normalized = normalizeVatNumber(nextValue);
    if (normalized === checkedVatNumber) return;

    // Any change invalidates the earlier result and the saved number.
    if (checkedVatNumber || validationStatus !== STATUS.idle || isValidating) {
      resetValidation();
      void saveVat(null);
    }
  }

  async function saveVat(number, status) {
    if (!canSetCartMetafields) return;

    try {
      if (number) {
        await shopify.applyMetafieldChange({
          type: 'updateCartMetafield',
          metafield: {
            namespace: VAT_METAFIELD_NAMESPACE,
            key: VAT_NUMBER_KEY,
            value: number,
            type: 'single_line_text_field',
          },
        });
        await shopify.applyMetafieldChange({
          type: 'updateCartMetafield',
          metafield: {
            namespace: VAT_METAFIELD_NAMESPACE,
            key: VAT_STATUS_KEY,
            value: status,
            type: 'single_line_text_field',
          },
        });
        return;
      }

      for (const key of [VAT_NUMBER_KEY, VAT_STATUS_KEY]) {
        await shopify.applyMetafieldChange({
          type: 'removeCartMetafield',
          namespace: VAT_METAFIELD_NAMESPACE,
          key,
        });
      }
    } catch (error) {
      console.warn('VAT Verify: could not update cart metafields', error);
    }
  }

  async function markUnverified(normalizedVat, id) {
    if (id !== requestId.current) return;
    setValidationStatus(STATUS.unverified);
    setCheckedVatNumber(normalizedVat);
    setVatNumber(normalizedVat);
    setCompanyName('');
    setFieldError('');
    await saveVat(normalizedVat, 'unverified');
  }

  async function validateVat() {
    const normalizedVat = normalizeVatNumber(vatNumber);

    if (!normalizedVat) {
      setFieldError(shopify.i18n.translate('vatNumberRequired'));
      return;
    }

    const countryCode = getCountryCode(normalizedVat);
    if (!countryCode) {
      setValidationStatus(STATUS.invalid);
      setCheckedVatNumber(normalizedVat);
      setFieldError(shopify.i18n.translate('vatMissingCountryCode'));
      return;
    }

    // Catch typos instantly and without an API call, also when VIES is down.
    if (localCheck(normalizedVat) === 'fail') {
      requestId.current += 1;
      setValidationStatus(STATUS.invalid);
      setCheckedVatNumber(normalizedVat);
      setCompanyName('');
      setFieldError(shopify.i18n.translate('vatInvalidFormat'));
      await saveVat(null);
      return;
    }

    const id = ++requestId.current;
    setFieldError('');

    // VIES only covers the EU (and Northern Ireland). Other numbers (GB, CH, NO...)
    // are saved for the merchant to check instead of blocking the buyer.
    if (!VIES_COUNTRY_CODES.has(countryCode)) {
      await markUnverified(normalizedVat, id);
      return;
    }

    setIsValidating(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), VAT_REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${VAT_API_URL}?vat_number=${encodeURIComponent(normalizedVat)}`,
        {signal: controller.signal},
      );

      let result = null;
      try {
        result = await response.json();
      } catch {
        result = null;
      }

      if (id !== requestId.current) return; // the buyer changed the number meanwhile

      if (result && result.valid === true) {
        const name = result.name && result.name !== '---' ? String(result.name) : '';
        setValidationStatus(STATUS.valid);
        setCheckedVatNumber(normalizedVat);
        setVatNumber(normalizedVat);
        setCompanyName(name);
        await saveVat(normalizedVat, 'verified');
        return;
      }

      // A definite "no": the registry says invalid, or the request itself was
      // rejected as malformed (4xx other than rate limiting).
      const rejectedAsMalformed =
        response.status >= 400 && response.status < 500 && response.status !== 429;

      if ((result && result.valid === false) || rejectedAsMalformed) {
        setValidationStatus(STATUS.invalid);
        setCheckedVatNumber(normalizedVat);
        setCompanyName('');
        setFieldError(shopify.i18n.translate('vatInvalid'));
        await saveVat(null);
        return;
      }

      // No clear answer (registry down, rate limited, unexpected response).
      await markUnverified(normalizedVat, id);
    } catch {
      // Network error or timeout: let the buyer continue, flag for manual check.
      await markUnverified(normalizedVat, id);
    } finally {
      clearTimeout(timeout);
      if (id === requestId.current) {
        setIsValidating(false);
      }
    }
  }
}
