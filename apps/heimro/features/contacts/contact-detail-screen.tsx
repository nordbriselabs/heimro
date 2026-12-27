/**
 * The page of a contact (spec F9, #473): its details, buttons to call, write or open the website,
 * what its invoices come to, and the documents and devices linked to it. A number or address the
 * app cannot open safely stays a text to copy, with a hint and without a button. Nothing opens
 * without a tap. "Bearbeiten" opens the form (#472); back from it, the page is read again.
 */
import type { Contact } from '@nordbrise/home-core';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { RecordRowView, type RecordRow } from '../documents/record-list';
import { deviceRow, documentRow } from '../documents/record-rows';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ActionButton } from '../ui/action-button';
import { mailUrl, phoneUrl, websiteUrl, type ContactUrl } from './contact-address';
import {
  findContactDetail,
  type ContactDetail,
  type LinkedInvoices,
  type PartRead,
} from './contact-detail';
import { openContactAddress, type ContactChannel } from './open-contact-address';

const DOCUMENTS_ROUTE = '/documents';
const EDIT_CONTACT_ROUTE = '/documents/contact/edit';

/** Builds the address of each channel from the stored text. */
const ADDRESS_OF: Readonly<Record<ContactChannel, (text: string) => ContactUrl | null>> =
  Object.freeze({ phone: phoneUrl, email: mailUrl, website: websiteUrl });

/** Props of `ContactDetailScreen`. */
export interface ContactDetailScreenProps {
  /** The route's `contactId`, as `useLocalSearchParams` hands it over. */
  readonly contactId: RouteParam;
}

/** The contact with what is linked to it, or why it cannot be shown. */
export function ContactDetailScreen({ contactId }: ContactDetailScreenProps) {
  return (
    <RouteEntityScreen
      param={contactId}
      find={findContactDetail}
      notFound={{
        title: 'routeEntity.contact.notFoundTitle',
        message: 'routeEntity.contact.notFound',
      }}
      wayOut={{ label: 'routeEntity.toDocuments', route: DOCUMENTS_ROUTE }}
    >
      {(detail, _access, reload) => <DetailView detail={detail} reload={reload} />}
    </RouteEntityScreen>
  );
}

function DetailView({
  detail: { contact, documents, devices },
  reload,
}: {
  readonly detail: ContactDetail;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.name}>
        {contact.name}
      </Text>
      <ContactFields contact={contact} />
      <ActionButton
        label={t('contactDetail.edit')}
        onPress={() =>
          router.push({ pathname: EDIT_CONTACT_ROUTE, params: { contactId: contact.id } })
        }
      />
      <LinkedPart title={t('contactDetail.documents')} part={documents} reload={reload}>
        {({ documents: linked, invoices }) => (
          <>
            {invoices === null ? null : <InvoiceTotal invoices={invoices} />}
            <Rows
              rows={linked.map((document) => documentRow(document, t))}
              empty={t('contactDetail.noDocuments')}
            />
          </>
        )}
      </LinkedPart>
      <LinkedPart title={t('contactDetail.devices')} part={devices} reload={reload}>
        {(linked) => (
          <Rows
            rows={linked.map((entry) => deviceRow(entry, t))}
            empty={t('contactDetail.noDevices')}
          />
        )}
      </LinkedPart>
    </ScrollView>
  );
}

/** Every detail that is filled in, in the order of the form. */
function ContactFields({ contact }: { readonly contact: Contact }) {
  const { t } = useTranslation();
  return (
    <>
      <Field label={t('contactForm.label.company')} value={contact.company} />
      <Field label={t('contactForm.label.trade')} value={t(`contactTrade.${contact.trade}`)} />
      <Channel channel="phone" value={contact.phone} />
      <Channel channel="email" value={contact.email} />
      <Channel channel="website" value={contact.website} />
      <Field label={t('contactForm.label.note')} value={contact.note} />
    </>
  );
}

/** A label with its value, which a long press selects for copying; nothing for an empty value. */
function Field({
  label,
  value,
  children = null,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly children?: ReactNode;
}) {
  if (value === null) return null;
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Text selectable style={styles.value}>
        {value}
      </Text>
      {children}
    </View>
  );
}

/** A phone number, e-mail address or website with its button, or the hint why there is none. */
function Channel({
  channel,
  value,
}: {
  readonly channel: ContactChannel;
  readonly value: string | null;
}) {
  const { t } = useTranslation();
  if (value === null) return null;
  const url = ADDRESS_OF[channel](value);
  return (
    <Field label={t(`contactForm.label.${channel}`)} value={value}>
      {url === null ? (
        <Text style={styles.secondary}>{t(`contactDetail.notOpenable.${channel}`)}</Text>
      ) : (
        <ActionButton
          label={t(`contactDetail.open.${channel}`)}
          onPress={() => void openContactAddress({ channel, url, shown: value })}
        />
      )}
    </Field>
  );
}

/** The sum of the invoices, and how many of them have no amount. */
function InvoiceTotal({ invoices }: { readonly invoices: LinkedInvoices }) {
  const { t } = useTranslation();
  const { totalCents, withAmount, withoutAmount } = invoices;
  return (
    <View style={styles.field}>
      {withAmount === 0 ? null : (
        <Text style={styles.total}>
          {t('contactDetail.invoiceTotal', { amount: format.money(totalCents) })}
        </Text>
      )}
      {withoutAmount === 0 ? null : (
        <Text style={styles.secondary}>
          {t('contactDetail.invoicesWithoutAmount', {
            count: withoutAmount,
            number: format.number(withoutAmount),
          })}
        </Text>
      )}
    </View>
  );
}

/** A section with what is linked, or why it could not be read. */
function LinkedPart<Value>({
  title,
  part,
  reload,
  children,
}: {
  readonly title: string;
  readonly part: PartRead<Value>;
  readonly reload: () => void;
  readonly children: (value: Value) => ReactNode;
}) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      {part.kind === 'failed' ? (
        <PartFailure error={part.error} onRetry={reload} />
      ) : (
        children(part.value)
      )}
    </View>
  );
}

/** What went wrong and what now, with a retry where reading again can help. */
function PartFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { title, message, action } = repositoryErrorKeys(error);
  return (
    <>
      <Text style={styles.label}>{t(title)}</Text>
      <Text>{t(message)}</Text>
      {/* No read fails for lack of storage; should one anyhow, reading again is no fix. */}
      {action === null || action.kind === 'manage-storage' ? null : (
        <ActionButton label={t(action.label)} onPress={onRetry} />
      )}
    </>
  );
}

/** The rows; not yet buttons, as documents and devices have no page of their own. */
function Rows({ rows, empty }: { readonly rows: readonly RecordRow[]; readonly empty: string }) {
  if (rows.length === 0) return <Text style={styles.secondary}>{empty}</Text>;
  return rows.map((row) => <RecordRowView key={row.id} row={row} />);
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the page takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  content: { gap: 20 },
  name: { fontSize: 24, fontWeight: 'bold' },
  field: { gap: 8 },
  label: { fontSize: 16, fontWeight: '600' },
  value: { fontSize: 16, color: '#1A1A1A' },
  section: { gap: 12 },
  sectionTitle: { fontSize: 18, fontWeight: '600' },
  total: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  // 7.4:1 on white, as the secondary texts of the wall detail.
  secondary: { color: '#555555' },
});
