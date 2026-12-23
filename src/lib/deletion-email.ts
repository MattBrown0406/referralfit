import { Alert, Linking } from 'react-native';

export const DELETION_EMAIL = 'matt@freedominterventions.com';

// Never attach identifiers, workspace contents or device details. The sender
// chooses their account address and must send the draft themselves.
export async function draftDeletionRequest(): Promise<void> {
  const subject = encodeURIComponent('ReferralFit account deletion request');
  const body = encodeURIComponent('Please delete my ReferralFit account and associated data, including my Directory contributions. Please confirm receipt and let me know what verification is needed.');
  try {
    await Linking.openURL(`mailto:${DELETION_EMAIL}?subject=${subject}&body=${body}`);
  } catch {
    Alert.alert('Could not open email', `No request was sent. Email ${DELETION_EMAIL} from your sign-in address to request deletion. Leave out client details.`);
  }
}
