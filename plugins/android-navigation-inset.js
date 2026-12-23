const { withMainActivity } = require('expo/config-plugins');

// The tab bar sits at the bottom of the React root. Reserve the navigation
// inset once at its Android host, leaving keyboard handling to adjustResize.
const insetHandler = `
    val content = requireNotNull(findViewById<android.view.View>(android.R.id.content))
    val baseBottom = content.paddingBottom
    androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val navigation = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars())
      view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, baseBottom + navigation.bottom)
      insets
    }
    androidx.core.view.ViewCompat.requestApplyInsets(content)`;

module.exports = function withAndroidNavigationInset(config) {
  return withMainActivity(config, (mod) => {
    const activity = mod.modResults;
    if (activity.language !== 'kt') throw new Error('Expected the Expo Kotlin MainActivity');
    if (activity.contents.includes(insetHandler)) return mod;
    const anchor = /^([ \t]*super\.onCreate\(null\);?)[ \t]*$/gm;
    if (activity.contents.match(anchor)?.length !== 1) {
      throw new Error('Check MainActivity.onCreate before applying the navigation inset');
    }
    activity.contents = activity.contents.replace(anchor, '$1' + insetHandler);
    return mod;
  });
};
