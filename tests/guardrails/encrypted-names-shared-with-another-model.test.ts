/**
 * A COLUMN SEALED ONLY BECAUSE IT SHARES A NAME IS NAMED HERE, OR NOT SEALED.
 *
 * The field-encryption layer seals by FIELD NAME: a name added to the manifest
 * for one model is sealed on every other model that has a text column of that
 * name, from the next write on. For free text the read path undoes it. For a
 * column the database constrains, a write is refused: a checklist's encrypted
 * `cancelReason` sealed `CrmBooking.cancelReason`, a code its CHECK limits to a
 * few words, and no booking could be cancelled. The lookup guard
 * (`encrypted-field-name-lookup-collision`) could not see it, because the
 * column is in no index.
 *
 * So the columns sealed by name alone are a closed list. A new one means a
 * manifest field took a name another model already uses: rename the new
 * encrypted column (`guidanceText`, `cancelReasonText`). Add a line only when
 * the other column is free text that should be sealed too, and nothing
 * constrains, compares or exports its stored value; a manifest entry of its
 * own says that better.
 */
import { ALL_ENCRYPTED_FIELD_NAMES, isEncryptedModel } from '@/lib/security/encrypted-fields';
import { encryptedColumns } from '@/lib/db/encrypted-columns';
import { parseSchemaModels } from '../helpers/prisma-schema-models';

/** Free text of models outside the manifest, sealed since before this list. */
const SEALED_BY_NAME = [
    'AccessReviewConnectedDecision.notes',
    'AgentAssessmentDomain.description',
    'AgentAssessmentQuestion.text',
    'AgentKillSwitchDrill.detail',
    'AiGovQuestion.text',
    'AssetRiskLink.rationale',
    'AuditPack.notes',
    'Clause.description',
    'ClauseProgress.notes',
    'ControlAsset.rationale',
    'ControlEvidenceLink.note',
    'ControlTemplate.description',
    'ControlTemplateTask.description',
    'ControlTestEvidenceLink.note',
    'ControlTestPlan.description',
    'Cve.summary',
    'DataSubjectRequest.rejectionReason',
    'FindingAsset.rationale',
    'Framework.description',
    'FrameworkMapping.rationale',
    'FrameworkPack.description',
    'FrameworkRequirement.description',
    'KeyRiskIndicator.description',
    'KriReading.note',
    'LegacyAccountResolution.note',
    'OrgMaturityRating.rationale',
    'OrgSecurityInitiative.description',
    'OrgThreatLevel.detail',
    'OrgThreatLevel.summary',
    'PlatformAgentKillSwitch.liftReason',
    'PlatformAgentKillSwitch.reason',
    'Policy.description',
    'PolicyApproval.comment',
    'PolicyTemplate.contentText',
    'ProcessMap.description',
    'QuestionnaireQuestion.prompt',
    'QuestionnaireTemplate.description',
    'RecipientList.description',
    'ReportTemplate.description',
    'RequirementMapping.rationale',
    'RequirementMappingSet.description',
    'RiskControl.rationale',
    'RiskCorrelation.rationale',
    'RiskScenario.description',
    'RiskSuggestionItem.description',
    'RiskSuggestionItem.rationale',
    'RiskSuggestionItem.threat',
    'RiskSuggestionItem.vulnerability',
    'RiskSuggestionSession.inputJson',
    'RiskTemplate.description',
    'TenantCustomRole.description',
    'VendorAssessmentTemplate.description',
    'VendorAssessmentTemplateQuestion.prompt',
    'VendorAssessmentTemplateSection.description',
    'VendorPostureEvent.summary',
    'VendorRelationship.purpose',
] as const;

const byNameAlone = encryptedColumns()
    .filter((c) => !isEncryptedModel(c.model))
    .map((c) => `${c.model}.${c.field}`)
    .sort();

/** The text columns outside the manifest that carry a name in `names`. */
function sharing(names: ReadonlySet<string>): string[] {
    return parseSchemaModels()
        .filter((m) => !isEncryptedModel(m.name))
        .flatMap((m) => m.fields.filter((f) => f.type === 'String' && names.has(f.name)).map((f) => `${m.name}.${f.name}`));
}

describe('a manifest field does not seal a column of another model by accident', () => {
    it('seals by name alone only the listed columns, and lists none it no longer seals', () => {
        expect(byNameAlone).toEqual([...SEALED_BY_NAME]);
    });

    it('would have reported the checklist column that sealed a booking code', () => {
        const withReason = new Set([...ALL_ENCRYPTED_FIELD_NAMES, 'cancelReason']);
        expect(sharing(withReason).filter((c) => !byNameAlone.includes(c))).toEqual(['CrmBooking.cancelReason']);
    });
});
