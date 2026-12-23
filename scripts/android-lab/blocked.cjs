'use strict';

// These never invoke the handset, a clipboard provider, another app or a
// notification service. Dismissed/cancelled results must not log a send.
const disabled = async () => { throw Error('Disabled in Android lab'); };
const no = async () => false;
const noop = () => {};
module.exports = {
  Linking: {
    openSettings: disabled, openURL: disabled, canOpenURL: no,
    getInitialURL: async () => null, addEventListener: () => ({ remove: noop }),
  },
  Share: {
    share: async () => ({ action: 'dismissedAction' }),
    sharedAction: 'sharedAction', dismissedAction: 'dismissedAction',
  },
  Clipboard: { getStringAsync: async () => '', setStringAsync: no },
  WebBrowser: { openAuthSessionAsync: disabled },
  ImagePicker: { launchImageLibraryAsync: async () => ({ canceled: true, assets: null }) },
  Notifications: {
    setNotificationHandler: noop, setNotificationChannelAsync: disabled,
    getPermissionsAsync: disabled, requestPermissionsAsync: disabled,
    getExpoPushTokenAsync: disabled, scheduleNotificationAsync: disabled,
    addNotificationResponseReceivedListener: () => ({ remove: noop }),
    cancelAllScheduledNotificationsAsync: noop, dismissAllNotificationsAsync: noop,
    clearLastNotificationResponseAsync: noop, getLastNotificationResponseAsync: async () => null,
    AndroidImportance: { DEFAULT: 0 }, SchedulableTriggerInputTypes: {},
  },
};
