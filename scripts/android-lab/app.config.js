// Only for the isolated source tree. Never extend the release config.
const { applicationId, checkEnvironment, scheme } = require('./policy.cjs');

module.exports = () => {
  checkEnvironment(process.env);
  return {
    name: 'RF Local Test', slug: 'rf-local-lab', version: '0.0.0',
    platforms: ['android'], scheme, icon: './assets/icon-referralfit.png',
    updates: { enabled: false, checkAutomatically: 'NEVER' },
    android: {
      package: applicationId, allowBackup: false,
      blockedPermissions: ['READ_CONTACTS','WRITE_CONTACTS','RECORD_AUDIO','CAMERA',
        'READ_EXTERNAL_STORAGE','WRITE_EXTERNAL_STORAGE','READ_MEDIA_IMAGES','READ_MEDIA_VIDEO',
        'READ_MEDIA_AUDIO','POST_NOTIFICATIONS','SYSTEM_ALERT_WINDOW'].map(p => 'android.permission.' + p),
    },
    plugins: ['expo-font', './android-guard.cjs'],
  };
};
