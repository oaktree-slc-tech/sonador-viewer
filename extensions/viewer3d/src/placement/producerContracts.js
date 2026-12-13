// Producers whose output this viewer recognises, by Manufacturer (0008,0070) and Manufacturer's Model
// Name (0008,1090): { manufacturer, modelName?, softwareVersions?(value) => boolean, units?,
// seriesReferencesAreSources? }. A contract lets a series-only reference count as source evidence and
// supplies units the instance does not declare. None is listed: the known writers of encapsulated STL
// either declare their units and reference instances (which needs no contract) or write no equipment
// tags by which they could be recognised.
export const PRODUCER_CONTRACTS = [];
