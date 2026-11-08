import 'package:sembast_web/sembast_web.dart';

/// Opens the browser's persistent IndexedDB database.
///
/// All web repositories share this database instance. Native platforms
/// continue to use the existing Isar database and bootstrap path.
class WebDatabase {
  WebDatabase._();

  static const databaseName = 'clinical_crumbs';

  static Future<Database>? _instance;

  static Future<Database> open() {
    return _instance ??= databaseFactoryWeb.openDatabase(databaseName);
  }
}
