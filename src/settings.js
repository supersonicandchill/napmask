// Opens this app's own page in the iOS Settings app (where the microphone switch is).
// "app" is the one Settings destination Apple officially supports. iOS asks for the
// microphone once; after a refusal the only way back is Settings.
import { NativeSettings, IOSSettings } from 'capacitor-native-settings';

// Resolves true if iOS opened Settings, false if it could not (for example in a browser).
export async function openAppSettings() {
  try {
    await NativeSettings.openIOS({ option: IOSSettings.App });
    return true;
  } catch {
    return false;
  }
}
