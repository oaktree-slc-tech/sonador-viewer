// The unit of a model's coordinates. STL declares none; the DICOM encapsulation does, in the
// Measurement Units Code Sequence (0040,08EA) of the Manufacturing 3D Model module (CID 7063, UCUM).
// A declared unit is used first, then one a recognised producer guarantees. Without either the unit is
// unknown: the eligibility rules may assume millimetres, only after a placement check passes. An
// invalid code or items that disagree are reported and never become a known unit.
//
// The codes are those the Segmentation Editor's STL import reads (seg-editor importers/stlScale.js).
// The M3D view displays each STL model at its known unit (applyModelUnits), so model and landmark
// coordinates are both millimetres in the scene.

const UNIT_ORIGINS = Object.freeze({ DECLARED: 'declared', PRODUCER: 'producer', ASSUMED: 'assumed' });
const UNIT_PROBLEMS = Object.freeze({ MISSING: 'missing', INVALID: 'invalid', CONFLICTING: 'conflicting' });

// Millimetres per unit, by UCUM code
const UCUM_MM = Object.freeze({ mm: 1, um: 0.001, cm: 10, m: 1000, '[in_i]': 25.4 });
const UNIT_NAMES = Object.freeze({ mm: 'millimetres', um: 'micrometres', cm: 'centimetres', m: 'metres', '[in_i]': 'inches' });

const asArray = value => (Array.isArray(value) ? value : value ? [value] : []);

/** The UCUM code of one Measurement Units Code Sequence item, or null for one this cannot read */
function codeOf(item) {
  const scheme = String((item && item.CodingSchemeDesignator) || '').trim();
  const code = String((item && item.CodeValue) || '').trim();
  if ((scheme && scheme !== 'UCUM') || !(code in UCUM_MM)) {
    return null;
  }
  return code;
}

/**
 * The unit of a model.
 *
 * @param {object} metadata - the instance's naturalized metadata
 * @param {object} [producer] - producerOf(): a recognised contract may guarantee `units` (a UCUM code)
 * @returns {{ unit: string|null, factor: number|null, origin: string|null, problem: string|null, name?: string }}
 *   `factor`: millimetres per model unit
 */
function unitsOf(metadata, producer) {
  const items = asArray(metadata && metadata.MeasurementUnitsCodeSequence);
  if (items.length) {
    const codes = items.map(codeOf);
    if (codes.some(code => code === null)) {
      return { unit: null, factor: null, origin: null, problem: UNIT_PROBLEMS.INVALID };
    }
    if (new Set(codes).size > 1) {
      return { unit: null, factor: null, origin: null, problem: UNIT_PROBLEMS.CONFLICTING };
    }
    const [unit] = codes;
    return { unit, factor: UCUM_MM[unit], origin: UNIT_ORIGINS.DECLARED, problem: null, name: UNIT_NAMES[unit] };
  }
  const guaranteed = producer && producer.contract && producer.contract.units;
  if (guaranteed && guaranteed in UCUM_MM) {
    return { unit: guaranteed, factor: UCUM_MM[guaranteed], origin: UNIT_ORIGINS.PRODUCER, problem: null, name: UNIT_NAMES[guaranteed] };
  }
  return { unit: null, factor: null, origin: null, problem: UNIT_PROBLEMS.MISSING };
}

/** Millimetres, assumed after a placement check */
const assumedMillimetres = () => ({ unit: 'mm', factor: 1, origin: UNIT_ORIGINS.ASSUMED, problem: null, name: UNIT_NAMES.mm });

/**
 * Scale a model's private display instance so that its vertices are in millimetres, the unit of the
 * patient coordinates the scene and its overlays use. Only a known unit (declared, or guaranteed by
 * the producer) scales; the shared geometry is never touched. Sets the scale, so applying it again
 * changes nothing. Returns the factor applied.
 *
 * @param {object} instance - the per-viewport Three.js mesh
 * @param {object} metadata - the instance's naturalized metadata
 * @param {object} [producer] - producerOf()
 */
function applyModelUnits(instance, metadata, producer) {
  if (!instance || !instance.scale || !instance.isMesh) {
    return 1;
  }
  const { factor } = unitsOf(metadata, producer);
  const scale = Number(factor) > 0 ? factor : 1;
  instance.scale.setScalar(scale);
  instance.updateMatrix();
  return scale;
}

export { applyModelUnits, assumedMillimetres, UCUM_MM, UNIT_NAMES, UNIT_ORIGINS, UNIT_PROBLEMS, unitsOf };
