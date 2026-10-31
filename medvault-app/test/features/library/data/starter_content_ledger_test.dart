import 'package:flutter_test/flutter_test.dart';
import 'package:medvault_app/features/library/data/bootstrap/starter_content_ledger.dart';
import 'package:medvault_app/features/library/data/updates/content_version.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  late SharedPreferences preferences;
  late StarterContentLedger ledger;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    preferences = await SharedPreferences.getInstance();
    ledger = StarterContentLedger(preferences);
  });

  test('registers bundled resource UUIDs', () async {
    await ledger.registerBundledResources(['starter-a', 'starter-b']);

    expect(ledger.knownResourceUuids, {'starter-a', 'starter-b'});
    expect(ledger.deletedResourceUuids, isEmpty);
  });

  test('records deletion of a known starter resource', () async {
    await ledger.registerBundledResources(['starter-a', 'starter-b']);

    expect(await ledger.recordDeletionIfStarter('starter-a'), isTrue);
    expect(ledger.deletedResourceUuids, {'starter-a'});
    expect(ledger.knownResourceUuids, {'starter-a', 'starter-b'});
  });

  test('does not record deletion of an unknown resource', () async {
    await ledger.registerBundledResources(['starter-a']);

    expect(await ledger.recordDeletionIfStarter('user-imported-pdf'), isFalse);
    expect(ledger.deletedResourceUuids, isEmpty);
  });

  test('preserves deletions when later starter resources are registered',
      () async {
    await ledger.registerBundledResources(['starter-a']);
    await ledger.recordDeletionIfStarter('starter-a');

    await ledger.registerBundledResources(['starter-a', 'starter-b']);

    expect(ledger.knownResourceUuids, {'starter-a', 'starter-b'});
    expect(ledger.deletedResourceUuids, {'starter-a'});
  });

  test('records and persists installed content version', () async {
    await ledger.recordInstalledContentVersion(const ContentVersion(3, 0));

    expect(ledger.installedContentVersion, const ContentVersion(3, 0));
    expect(StarterContentLedger(preferences).installedContentVersion,
        const ContentVersion(3, 0));
  });

  test('preserves installed version when resources and deletions change',
      () async {
    await ledger.recordInstalledContentVersion(const ContentVersion(4, 0));
    await ledger.registerBundledResources(['starter-a', 'starter-b']);
    await ledger.recordDeletionIfStarter('starter-a');

    expect(ledger.installedContentVersion, const ContentVersion(4, 0));
    expect(ledger.deletedResourceUuids, {'starter-a'});
  });


  test('reads a legacy integer installed version', () async {
    SharedPreferences.setMockInitialValues({
      StarterContentLedger.storageKey:
          '{"knownResourceUuids":[],"deletedResourceUuids":[],"installedContentVersion":7}',
    });
    preferences = await SharedPreferences.getInstance();
    ledger = StarterContentLedger(preferences);

    expect(ledger.installedContentVersion, const ContentVersion(7, 0));
  });

  test('persists and reloads a decimal content version as a string', () async {
    await ledger.recordInstalledContentVersion(const ContentVersion(7, 1));

    final stored = preferences.getString(StarterContentLedger.storageKey);
    expect(stored, contains('"installedContentVersion":"7.1"'));

    final reopened = StarterContentLedger(preferences);
    expect(reopened.installedContentVersion, const ContentVersion(7, 1));
    expect(reopened.installedContentVersion.toString(), '7.1');
  });

  test('reads legacy ledger without an installed version', () async {
    SharedPreferences.setMockInitialValues({
      StarterContentLedger.storageKey: '{"knownResourceUuids":["starter-a"],'
          '"deletedResourceUuids":["starter-a"]}',
    });
    preferences = await SharedPreferences.getInstance();
    ledger = StarterContentLedger(preferences);

    expect(ledger.knownResourceUuids, {'starter-a'});
    expect(ledger.deletedResourceUuids, {'starter-a'});
    expect(ledger.installedContentVersion, isNull);

    await ledger.registerBundledResources(['starter-b']);
    expect(ledger.installedContentVersion, isNull);
    expect(ledger.deletedResourceUuids, {'starter-a'});
  });

  test('normalizes title and includes topic in resource identity', () {
    expect(
      StarterContentLedger.resourceIdentity(
        title: '  Parkinson’s   Disease ',
        topicUuid: 'neurology-topic',
      ),
      StarterContentLedger.resourceIdentity(
        title: 'parkinson’s disease',
        topicUuid: 'neurology-topic',
      ),
    );
    expect(
      StarterContentLedger.resourceIdentity(
        title: 'parkinson’s disease',
        topicUuid: 'cardiology-topic',
      ),
      isNot(
        StarterContentLedger.resourceIdentity(
          title: 'parkinson’s disease',
          topicUuid: 'neurology-topic',
        ),
      ),
    );
  });

  test('registers and persists UUID-to-identity mappings', () async {
    final identity = StarterContentLedger.resourceIdentity(
      title: 'Asthma',
      topicUuid: 'respiratory-topic',
    );

    await ledger.registerBundledResourceIdentities({
      'published-uuid': identity,
      'local-uuid': identity,
    });

    final reopened = StarterContentLedger(preferences);
    expect(
      reopened.knownResourceIdentities,
      {'published-uuid': identity, 'local-uuid': identity},
    );
    expect(
      reopened.knownResourceUuids,
      containsAll(['published-uuid', 'local-uuid']),
    );
  });

  test('preserves deleted identities when later identities are registered',
      () async {
    final identity = StarterContentLedger.resourceIdentity(
      title: 'Asthma',
      topicUuid: 'respiratory-topic',
    );
    await ledger.registerBundledResourceIdentities({'old-uuid': identity});
    await ledger.recordDeletionIfStarter(
      'old-uuid',
      title: 'Asthma',
      topicUuid: 'respiratory-topic',
    );

    await ledger.registerBundledResourceIdentities({
      'new-uuid': identity,
      'another-uuid': StarterContentLedger.resourceIdentity(
        title: 'Pneumonia',
        topicUuid: 'respiratory-topic',
      ),
    });

    final reopened = StarterContentLedger(preferences);
    expect(reopened.deletedResourceIdentities, contains(identity));
    expect(reopened.deletedResourceUuids, contains('old-uuid'));
    expect(reopened.knownResourceIdentities['new-uuid'], identity);
    expect(reopened.installedContentVersion, isNull);
  });

  test('persists ledger across instances', () async {
    await ledger.registerBundledResources(['starter-a']);
    await ledger.recordDeletionIfStarter('starter-a');

    final reopenedLedger = StarterContentLedger(preferences);

    expect(reopenedLedger.knownResourceUuids, {'starter-a'});
    expect(reopenedLedger.deletedResourceUuids, {'starter-a'});
  });
}
