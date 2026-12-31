/**
 * The page of a contact (spec F9, #473): its details, buttons to call, write or open the website,
 * what its invoices come to, and the documents and devices linked to it. A number or address the
 * app cannot open safely stays a text to copy, with a hint and without a button. Nothing opens
 * without a tap. "Bearbeiten" opens the form (#472); back from it, the page is read again. A tap on
 * a device (#474) or a document (#475) opens its page. "Kontakt löschen" asks first and leads back to
 * the lists (#481).
 */
import type { Contact } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { DetailField, DetailPage, LinkedPart, LinkedRows } from '../documents/detail-page';
import { useOpenDocument } from '../documents/open-document';
import { deviceRow, documentRow } from '../documents/record-rows';
import { useOpenOnce } from '../navigation/use-open-once';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen, TO_DOCUMENTS } from '../objects/route-entity-screen';
import { DeleteRecordButton } from '../trash/delete-record-button';
import { ActionButton } from '../ui/action-button';
import { mailUrl, phoneUrl, websiteUrl, type ContactUrl } from './contact-address';
import { findContactDetail, type ContactDetail, type LinkedInvoices } from './contact-detail';
import { openContactAddress, type ContactChannel } from './open-contact-address';

const EDIT_CONTACT_ROUTE = '/documents/contact/edit';
const DEVICE_ROUTE = '/documents/device/[deviceId]';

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
      wayOut={TO_DOCUMENTS}
    >
      {(detail, { repositories }, reload) => (
        <DetailView detail={detail} repositories={repositories} reload={reload} />
      )}
    </RouteEntityScreen>
  );
}

function DetailView({
  detail: { contact, documents, devices },
  repositories,
  reload,
}: {
  readonly detail: ContactDetail;
  readonly repositories: Repositories;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  // One lock for the button and the devices, so quick taps on two of them open one, too.
  const open = useOpenOnce(router.push);
  const openDocument = useOpenDocument();
  return (
    <DetailPage name={contact.name}>
      <ContactFields contact={contact} />
      <ActionButton
        label={t('contactDetail.edit')}
        onPress={() => open({ pathname: EDIT_CONTACT_ROUTE, params: { contactId: contact.id } })}
      />
      <DeleteRecordButton
        item={{ kind: 'contact', record: contact }}
        repositories={repositories}
        reload={reload}
      />
      <LinkedPart title={t('contactDetail.documents')} part={documents} reload={reload}>
        {({ documents: linked, invoices }) => (
          <>
            {invoices === null ? null : <InvoiceTotal invoices={invoices} />}
            <LinkedRows
              rows={linked.map((document) => documentRow(document, t))}
              empty={t('contactDetail.noDocuments')}
              open={openDocument}
            />
          </>
        )}
      </LinkedPart>
      <LinkedPart title={t('contactDetail.devices')} part={devices} reload={reload}>
        {(linked) => (
          <LinkedRows
            rows={linked.map((entry) => deviceRow(entry, t))}
            empty={t('contactDetail.noDevices')}
            open={{
              hint: t('documentsTab.deviceHint'),
              onOpen: (deviceId) => open({ pathname: DEVICE_ROUTE, params: { deviceId } }),
            }}
          />
        )}
      </LinkedPart>
    </DetailPage>
  );
}

/** Every detail that is filled in, in the order of the form. */
function ContactFields({ contact }: { readonly contact: Contact }) {
  const { t } = useTranslation();
  return (
    <>
      <DetailField label={t('contactForm.label.company')} value={contact.company} />
      <DetailField
        label={t('contactForm.label.trade')}
        value={t(`contactTrade.${contact.trade}`)}
      />
      <Channel channel="phone" value={contact.phone} />
      <Channel channel="email" value={contact.email} />
      <Channel channel="website" value={contact.website} />
      <DetailField label={t('contactForm.label.note')} value={contact.note} />
    </>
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
    <DetailField label={t(`contactForm.label.${channel}`)} value={value}>
      {url === null ? (
        <Text style={styles.secondary}>{t(`contactDetail.notOpenable.${channel}`)}</Text>
      ) : (
        <ActionButton
          label={t(`contactDetail.open.${channel}`)}
          onPress={() => void openContactAddress({ channel, url, shown: value })}
        />
      )}
    </DetailField>
  );
}

/** The sum of the invoices, and how many of them have no amount. */
function InvoiceTotal({ invoices }: { readonly invoices: LinkedInvoices }) {
  const { t } = useTranslation();
  const { totalCents, withAmount, withoutAmount } = invoices;
  return (
    <View style={styles.invoices}>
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

const styles = StyleSheet.create({
  invoices: { gap: 8 },
  total: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  // 7.4:1 on white, as the secondary texts of the wall detail.
  secondary: { color: '#555555' },
});
