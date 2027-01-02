/**
 * Person columns: the schema columns that hold a person's name, address or
 * login, in any form (#5950, owner decision 2026-11-25).
 *
 * ═══ WHAT READS IT ═══
 *
 * The Prisma audit extension (`buildDiffJson` in `src/lib/prisma.ts`) writes a
 * row for every `update` / `upsert` in a tenant context, and records the VALUES
 * of the changed columns in `detailsJson.after` / `detailsJson.before` (and the
 * same in `diffJson`). For a column listed here it records the NAME of the field
 * in `changedFields` and in `withheldFields`, and no value — the way it already
 * names an Epic B encrypted field without recording it.
 *
 * Why: an audit row is immutable and hash-chained, so a DSAR erasure can null
 * `userId` and nothing else, and `detailsJson` streams to the tenant's SIEM
 * (Epic C.4), whose contract is an opaque id. A value written there is a value
 * nobody can take back. The record the row is about (`entityId`) still names
 * who, while the record exists.
 *
 * "In any form" is deliberate. A ciphertext column (`emailEncrypted`) and a
 * keyed lookup hash (`emailHash`) are listed beside the plaintext one: the
 * prior row is read through the decrypting client, so a PII column `@map`'d to
 * its ciphertext reaches `before` as PLAINTEXT, and a lookup hash is the
 * address in another spelling for whoever holds the deployment key.
 *
 * ═══ WHAT HOLDS IT ═══
 *
 * `tests/guardrails/audit-person-columns-classified.test.ts` fails while any
 * schema column whose name looks like an e-mail or a name (`/mail|name/i`, on a
 * `String` or `Json` column) is in neither {@link PERSON_COLUMNS} nor
 * {@link NOT_PERSON_COLUMNS}, and while either list names a column the schema
 * does not have. A new column is a decision, not a default: list it here, or
 * list it below with the reason it names no person.
 */

export const PERSON_COLUMNS: Readonly<Record<string, readonly string[]>> = {
    // ─── Accounts (PII middleware: `@map`'d to ciphertext, decrypted on read) ───
    User: ['email', 'emailHash', 'name'],
    UserIdentityLink: ['emailAtLinkTime', 'emailAtLinkTimeHash'],

    // ─── Invitations: the invitee, before any account exists ───
    TenantInvite: ['email'],
    OrgInvite: ['email'],

    // ─── A test count: who counted, and who stood by for the client (Infleqt Audit 7b) ───
    AuditInventoryCountPlace: ['countedByNames', 'attendedByNames'],

    // ─── Outbound mail: the recipient ───
    NotificationOutbox: ['toEmail', 'toEmailEncrypted'],

    // ─── Directory and HR rosters ───
    // Written on every identity / HRIS sync upsert, which is why this list
    // exists at all: each sync used to put the before and after of a person's
    // name and address into the trail.
    ConnectedIdentityAccount: [
        'email',
        'displayName',
        'mailNickname',
        'samAccountName',
        'userPrincipalName',
    ],
    Employee: [
        'fullName',
        'givenName',
        'familyName',
        'middleName',
        'preferredName',
        'legalName',
        'workEmail',
    ],
    PreHire: ['fullName'],
    // A legacy application's own account table. `username` is a login, often
    // built from the person's name (`jsmith`), so it is a person column here;
    // `accountKey`, the row's identifier in that application, is not listed,
    // as part 1 classified it.
    LegacyAccount: ['username', 'displayName', 'givenName', 'familyName', 'email'],

    // ─── People outside the tenant ───
    TrustCenterAccessRequest: ['requesterName', 'requesterEmail'],
    // Legacy dual-write PII: the plaintext column, its ciphertext twin and the
    // lookup hash. `phone` is not name- or e-mail-shaped and the guard does not
    // ask about it; it is listed because it is the same person's contact detail.
    VendorContact: [
        'name',
        'nameEncrypted',
        'email',
        'emailEncrypted',
        'emailHash',
        'phone',
        'phoneEncrypted',
    ],
    VendorAssessment: ['respondentEmail'],

    // ─── CRM records (Inflect Business P03) ───
    // A customer's people, and the person a lead names. The account and the
    // lead's company name are listed too: a customer is often a sole trader
    // trading under their own name, and the trail is immutable, so a value
    // written there could not be erased with the record. The phone columns are
    // not name- or e-mail-shaped; they are the same person's contact detail.
    CrmAccount: ['name', 'nameKey'],
    // ERP's counterparties (P14.1): a sole trader's legal name is a person's name.
    ErpCustomer: ['legalName', 'legalNameKey'],
    ErpSupplier: ['legalName', 'legalNameKey'],
    // P20.1 — the other party of a bank transaction as the bank names it, and
    // its account (a person's as often as a company's), with the line as
    // received. Listed voluntarily: none is named like a name.
    ErpBankStatementLine: ['bankNarrative', 'payerText', 'payerIdentifier', 'payerIdentifierHash', 'payerIdentifierTail', 'paymentReference', 'originalLineText'],
    ErpBankMovement: ['paymentReference'],
    ErpBankAccount: ['bankIdentifier', 'bankIdentifierHash', 'bankIdentifierTail'],
    // P22: why somebody is away is a fact about their health or family, and an
    // identifier's hash equals the person's identifier to whoever holds the key.
    ErpAbsence: ['absenceKind'],
    ErpEmployeeStatutoryRecord: ['statutoryName', 'personalIdentifier', 'personalIdentifierHash', 'bankIban'],
    // P23: who a salary instruction would pay, and into which account.
    ErpSalaryInstruction: ['instructionPayee', 'instructionIban'],
    // P21: a payee may be a person (a sole trader, an employee), and what is
    // written about a payment or a drawer may name one.
    ErpPayee: ['payeeLegalName', 'payeeAccountNumber', 'payeeAccountHash', 'payeeAccountTail'],
    ErpPaymentObligation: ['obligationLabel'],
    ErpPaymentInstruction: ['remittanceText'],
    ErpCashVoucher: ['voucherMemo'],
    ErpCashCount: ['countNote'],
    CrmPerson: ['fullName', 'nameKey', 'emailAddress', 'emailHash', 'phoneNumber', 'phoneHash'],
    CrmLead: [
        'companyName',
        'companyNameKey',
        'personName',
        'personNameKey',
        'emailAddress',
        'emailHash',
        'phoneNumber',
        'phoneHash',
    ],
    // P03.3 — an import row's cells as received: whatever names, addresses and
    // numbers the file carried. Named, never valued, in the audit diff.
    CrmImportRow: ['stagedCells'],
    // P06.1 — a quote revision's buyer as offered: the account's name and
    // identifiers, a contact person's name and a billing address. Frozen
    // with the revision, so named, never valued, in the audit diff.
    CrmQuoteRevision: ['buyerJson'],
    // P17 — the counterparty of a document as it stood at the supply: a sole
    // trader is named for a person. Named, never valued, in the audit diff.
    ErpTaxEntry: ['counterpartyJson'],
    // P06.2 — the person who signed or confirmed a customer's acceptance,
    // as the seller recorded them. Named, never valued, in the audit diff.
    CrmQuoteDecision: ['signatoryName'],
    // P06.3a — the person a quote was presented to, as the seller recorded
    // them. Named, never valued, in the audit diff.
    CrmQuotePresentation: ['presentedToName'],
    // P08.2 — a synced message's sender and recipients as the mailbox
    // reported them (the sender's keyed hash is the same address), and the
    // synthetic mailbox's. Listed voluntarily: none is named like an address.
    CrmMailMessage: ['senderAddress', 'senderHash', 'recipientAddresses'],
    // Islestone module A9b — a PM public form's requester, as they gave
    // themselves: the name, the address and the address's keyed hash.
    // A39a: a person a source of an import names, encrypted.
    ImportPersonMatch: ['displayNameEncrypted'],
    IntakeRequest: ['requesterDisplayName', 'requesterAddress', 'requesterAddressHash'],
    // A9c: a blocked sender and an inbound email's sender, each only the
    // address's keyed hash.
    IntakeBlockedSender: ['addressHash'],
    IntakeInboundEmail: ['senderAddressHash'],
    CrmChannelFixtureMessage: ['fixtureSender', 'fixtureRecipients'],
    // P08.2 — the address a reply is sent to, taken from the conversation's
    // latest inbound message, and its keyed hash (the same address).
    CrmMailReply: ['replyRecipient', 'replyRecipientHash'],
    // P09.1a — a list subscription's keyed hash of the person's address at
    // subscription, and a suppression's keyed hash with its masked hint
    // ("a…@example.com"). Listed voluntarily: none is named like an address.
    CrmListSubscription: ['contactHash'],
    CrmSuppression: ['contactHash', 'addressHint'],
    // P09.2a2 — a delivery's keyed hash of the recipient's address, and the
    // sink's record of an opt-out with the same keyed hash and a suppression's
    // masked hint. Listed voluntarily: none is named like an address.
    CrmCampaignDelivery: ['contactHash'],
    CrmMarketingSinkEntry: ['contactHash', 'addressHint'],
} as const;

/**
 * Columns whose name looks like an e-mail or a name and which hold no person's,
 * each with the reason. Their values stay in the audit diff.
 *
 * Keyed `Model.field`. The reason is for the reviewer: say what the column
 * names, not that it is "fine".
 */
export const NOT_PERSON_COLUMNS: Readonly<Record<string, string>> = {
    // ─── Agent code execution (Step 3) ───
    'AgentRunCodeArtefact.codeFileName':
        'The name a run_code program gave a file in /work/out, one path segment under the read-back name rule: a file name, not a person. Encrypted all the same, because the program chose it.',

    // ─── Workspace configuration (owner decision 2, 2026-11-25) ───
    'TenantNotificationSettings.defaultFromName':
        'The workspace sender identity: configuration, like an organisation name. Who changed it to what is the question its audit row answers.',
    'TenantNotificationSettings.defaultFromEmail':
        'The workspace sender address: configuration, like an organisation name. Who changed it to what is the question its audit row answers.',
    'TenantNotificationSettings.complianceMailbox':
        'The workspace compliance mailbox: configuration. Who redirected it to what is the forensic question its audit row answers.',
    'TenantIdentityProvider.emailDomains':
        'The e-mail domains an identity provider serves: domains, not addresses.',

    // ─── Organisations and workspaces ───
    'Tenant.name': 'A workspace name.',
    'Organization.name': 'An organisation name.',
    'Vendor.name': 'A vendor organisation name.',
    'Vendor.legalName': 'A vendor organisation legal name.',
    'TrustCenter.displayName': "The workspace's public trust-center name.",
    'ModuleOutboxEvent.jobName':
        'The background job that consumes a module event (`crm-…` / `erp-…`): a code, never a person.',
    'ModuleOutboxEvent.eventName':
        "The published contract a module event follows, such as crm.deal.stage_changed (microservice enabler E1): a code identifier.",
    'CrmPipeline.name': "A sales pipeline's name (CRM P04): configuration a sales manager writes, like a workspace name.",
    'CrmStage.name': "A pipeline stage's name (CRM P04): configuration, such as New, Quote or Won.",
    'CrmProduct.productName': "A catalogue product's name (CRM P06.1): what is sold, such as a service package.",
    'CrmProduct.productNameKey': "The same product name folded for search (CRM P06.1).",

    // ─── Groups and directory objects that are not people ───
    'ScimGroup.displayName': 'A directory group name.',
    'TenantEntraGroupMapping.aadGroupName': 'An Entra group name.',
    'IdentityDepartmentGroupRule.groupName': 'A directory group name.',
    'TenantSecuritySettings.identityDefaultGroupName': 'A directory group name.',
    'DiscoveredThirdPartyApp.displayName': 'A third-party application name.',
    'Device.hostname': 'A device host name.',

    // ─── Agents, tools and models ───
    'RegisteredAgent.name': 'An agent name.',
    'PeerAgent.name': "A peer organisation's agent name.",
    'HostConsumer.name': 'An A2A host consumer (an application) name.',
    'AgentHarnessEstate.name': 'A client estate name.',
    'AgentAssessmentDomain.name': 'An assessment domain name.',
    'TenantSkill.name': 'A skill name.',
    'WorkflowStep.subagentName': "A profile's sub-agent name.",
    'RegisteredAgentTool.toolName': 'A tool name.',
    'McpToolManifestPin.toolName': 'A tool name.',
    'ExternalToolParameterSet.toolName': 'A tool name.',
    'AgentBehaviourWindow.toolNames': 'Tool names.',
    'AgentProfileVersion.toolNames': 'Tool names.',
    'AgentProfileVersion.deferredToolNames': 'Tool names.',
    'AccessReviewAgentNarrowing.toolName': 'A tool name.',
    'AgentActionReceipt.toolName': 'A tool name.',
    'ExternalWriteJournal.connectionName': 'An integration connection name.',
    'ExternalWriteJournal.toolName': 'A tool name.',
    'ExternalWriteJournal.advertisedToolName': 'A tool name.',
    'ExternalToolPriorStateRead.writeToolName': 'A tool name.',
    'ExternalToolPriorStateRead.readToolName': 'A tool name.',
    'OpenShellSandboxLease.providerName': 'A sandbox provider name.',
    'OpenShellSandboxLease.sandboxName':
        "The gateway's own canonical name for a sandbox, e.g. " +
        "'unbeatable-whitefly' — generated by the gateway, never chosen or " +
        'supplied by a person.',
    'RiskSuggestionSession.modelName': 'A model name.',
    'VendorDocExtraction.modelName': 'A model name.',

    // ─── Credentials and connections ───
    'TenantApiKey.name': 'An API key label.',
    'TenantDeviceToken.name': 'A device token label.',
    'TenantIdentityProvider.name': 'An identity provider label.',
    'IntegrationConnection.name': 'An integration connection label.',
    'TenantCustomRole.name': 'A custom role name.',

    // ─── Compliance records ───
    'AiGovDomain.name': 'An assessment domain name.',
    'AiSystem.name': 'An AI system name.',
    'Asset.name': 'An asset name.',
    'AuditCycle.name': 'An audit cycle name.',
    'AuditFirmRequestField.fieldName': "An audit firm's request field name (Infleqt Audit 4Ug), such as Area: configuration the firm's partners write.",
    'AuditPack.name': 'An audit pack name.',
    'AccessReview.name': 'A campaign name.',
    'AutomationRule.name': 'An automation rule name.',
    'Control.name': 'A control name.',
    'ControlTestPlan.name': 'A test plan name.',
    'Framework.name': 'A framework name.',
    'FrameworkPack.name': 'A framework pack name.',
    'RequirementMappingSet.name': 'A mapping set name.',
    'BusinessImpactAnalysis.name': 'An analysis name.',
    'TrainingCourse.name': 'A course name.',
    'ProcessMap.name': 'A process map name.',
    'InboundQuestionnaire.name': 'A questionnaire name.',
    'RiskScenario.name': 'A risk scenario name.',
    'RiskHierarchyNode.name': 'A risk hierarchy node name.',
    'KeyRiskIndicator.name': 'An indicator name.',
    'ReportTemplate.name': 'A report template name.',
    'QuestionnaireTemplate.name': 'A questionnaire template name.',
    'VendorAssessmentTemplate.name': 'An assessment template name.',
    'VendorEvidenceBundle.name': 'An evidence bundle name.',
    'Nis2GapDomain.name': 'A NIS2 gap domain name (localised JSON).',
    'Team.name': "A PM module team's name.",
    'WorkflowState.name': "A PM module workflow state's name.",
    'Project.name': "A PM module project's name.",
    'WorkItemType.name': "A PM module work item type's name.",
    'Label.name': "A PM module label's name.",
    'Firm.firmName': 'The name of a company that people of a workspace come from (Islestone module 8.4h); encrypted at rest.',
    'Firm.nameHash': "A keyed hash of a firm's name, which keeps it unique (Islestone module 8.4h).",
    'CustomField.name': "A PM module project's custom field's name.",
    'CustomFieldOption.name': "A PM module custom field option's name.",
    'SavedView.name': "A PM module saved view's name, chosen by the person who saved it.",
    'Dashboard.name': "A PM module dashboard's name, chosen by the person who saved it.",
    'Cycle.name': "A PM module cycle's optional name.",
    'Milestone.name': "A PM module project milestone's name.",
    'PageVersion.name': "The name a person gave a saved version of a PM module page.",
    'WorkItemTemplate.name': "A PM module project item template's name.",
    'PmAutomationRule.name': "A PM module automation rule's name (Islestone module A35a).",
    'WorkItemReviewStep.name': "A PM module work item's review step's name (A13a).",
    'Checklist.name': "A PM module checklist's name (A33a).",
    'ChecklistVersion.name': "The name a PM module checklist's version was saved under (A33a).",
    'ChecklistRecord.name': "A PM module checklist record's optional name, such as the day it was run (A33b).",
    'StatusReportDefinition.name': "What a PM module project calls one of its status reports (7.4b).",
    'StatusReport.name': "The name a PM module status report was drafted under (7.4b).",
    'WorkItemTypeReviewStep.name': "A PM module work item type's default review step's name (A13b).",
    'IntakeForm.name': "A PM module project intake form's name.",
    'RecipientList.name': "A PM module recipient list's name; its people are member ids (A12g).",
    'ChatConnection.workspaceNameEncrypted': "The name of a Slack workspace connected to the PM module (A38b).",
    'ChatChannel.channelNameEncrypted': 'The name of a Slack channel automation rules post to (A38e).',
    'Webhook.name': "A PM module webhook's name (A37c).",
    'Webhook.eventNames': 'The names of the events a PM module webhook listens to (A37c).',
    'WebhookDelivery.eventName': 'The name of the event a PM module webhook delivery carries (A37c).',
    'ProjectIntake.emailToken': "The random local part of a PM module project's intake address (A9c): a mailbox, not a person's. Redacted in the diff as a token.",
    'IntakeInboundEmail.emailId': "The mail provider's id of a received email (A9c).",
    'InboundCommentEmail.emailId': "The mail provider's id of a received reply (A38a).",
    'Initiative.name': "A PM module initiative's name.",
    'ProjectTemplate.name': "A PM module project template's name.",
    'WorkingCalendar.name': "A PM module working calendar's name, chosen by a module Admin.",
    'WorkingCalendarHoliday.name': "A PM module working calendar holiday's name.",
    'SearchVector.configName': "The name of the text-search configuration a PM module work item's vector was computed with (A11a).",
    'PageSearchVector.configName': "The name of the text-search configuration a PM module page's vector was computed with (A11d).",
    'AttachmentSearchVector.configName': "The name of the text-search configuration a PM module attachment name's vector was computed with (A32g).",

    // ─── Files ───
    'Evidence.fileName': 'An uploaded file name.',
    'ErpOfficialFile.officialName': 'The name an official file takes (Inflect Business P32): a layout, a day and the company number.',
    'StoredFile.fileName': 'An uploaded file name (Islestone module A31a); encrypted at rest.',
    'FileUpload.fileName': 'An uploaded file name (Islestone module A31a); encrypted at rest.',
    'FileRecord.originalName': 'An uploaded file name.',
    'StoredUpload.originalName': 'An uploaded file name.',
    'ArchiveImport.archiveName': 'An uploaded archive name.',
    'AuditEvidenceRequestClientItem.deletedFileName': 'The name of an uploaded file deleted since.',
    'AuditEvidenceRequestTemplate.deletedFileName': 'The name of an uploaded file deleted since.',
    'Nis2ExternalAssessmentFile.originalName': 'An uploaded file name (#6287).',
    'Nis2ExternalAssessmentArchive.originalName': 'An uploaded archive name (#6294).',
    'AuditDataset.sourceFileName': 'The name of the client file a dataset was imported from (Infleqt Audit 6a).',
    'AuditDataset.sheetName': 'The name of the sheet a dataset was imported from (Infleqt Audit 6a).',
    'AuditDatasetStockRow.itemName': "A product's name in the client's file (Infleqt Audit 6a).",
    'AuditDatasetMovementRow.itemName': "A product's name in the client's file (Infleqt Audit 6a).",
    'AuditDatasetSalesRow.itemName': "A product's name in the client's file (Infleqt Audit 6a).",
    'AuditDatasetCostRow.itemName': "A product's name in the client's file (Infleqt Audit 6a).",
    'AuditDatasetPriceRow.itemName': "A product's name in the client's file (Infleqt Audit 6a).",
    'AuditDatasetItem.itemName': "A product's name in the client's file, one of those its lines give (Infleqt Audit 6d).",
    'AuditInventoryCountLine.itemName': "A product's name, from the client's file or as somebody typed it in the store (Infleqt Audit 7b).",
    'AuditInventoryResult.itemName': "A product's name, from the client's file (Infleqt Audit 7c).",
    'ErpStockExportFile.exportFileName': 'The fixed name of one file of a stock evidence export, decided by the format and never typed (Inflect Business P26).',
};

/** The person columns of one model, as a set; empty for a model with none. */
export function personColumnsOf(model: string | undefined): ReadonlySet<string> {
    return new Set(model ? PERSON_COLUMNS[model] ?? [] : []);
}
